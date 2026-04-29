/**
 * api_gateway.js
 * 
 * Purpose: The API Gateway for ProConnect. 
 * Why it's needed: This handles incoming HTTP requests from the Front-End, 
 * manages authentication, accepts file uploads (Multer), and offloads 
 * heavy PDF parsing onto BullMQ so the server never "blocks" or freezes.
 * 
 * CHANGE: Removed hardcoded Job model. Now accepts raw Job Description text
 * from the recruiter and passes it through to the Worker for dynamic analysis.
 */

require("dotenv").config();
const express = require("express");
const multer = require("multer");
const fs = require("fs");
const path = require("path");
const { Queue } = require("bullmq");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const connectDB = require("./database");

// --- MongoDB Models ---
const User = require("./models/User");
const Application = require("./models/Application");

// --- Initialize App & Queue ---
const app = express();
app.use(express.json());

connectDB(); // Boot up database

// Warn loudly if JWT_SECRET is not set — this is a security risk
if (!process.env.JWT_SECRET) {
  console.warn("[Gateway] ⚠️  WARNING: JWT_SECRET is not set in .env. Using insecure fallback. Set it before any public deployment.");
}
const JWT_SECRET = process.env.JWT_SECRET || "insecure-dev-secret-change-me";

// Create the Message Broker queue connection
const jobsQueue = new Queue("jobs", {
  connection: { url: process.env.REDIS_URL || "redis://localhost:6379" }
});

// Ensure uploads directory exists
const uploadsDir = path.join(__dirname, "uploads");
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir);
}

// Save uploads to disk temporarily instead of choking MongoDB with buffers
const upload = multer({ 
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, uploadsDir),
    filename: (req, file, cb) => cb(null, Date.now() + "-" + file.originalname)
  }),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB max
  fileFilter: (req, file, cb) => {
    if (file.mimetype === "application/pdf") cb(null, true);
    else cb(new Error("Only PDFs are allowed"));
  }
});


// ==========================================
// 1. AUTHENTICATION (Register & Login)
// ==========================================
app.get("/health", (req, res) => {
  res.json({ status: "ok", service: "api" });
});

app.post("/api/v1/auth/register", async (req, res) => {
  try {
    const { name, email, password } = req.body;
    
    // Check if user exists
    const existing = await User.findOne({ email });
    if (existing) return res.status(400).json({ error: "Email already exists" });

    // Hash the password securely and save
    const passwordHash = await bcrypt.hash(password, 10);
    const user = await User.create({ name, email, passwordHash });

    res.status(201).json({ message: "Registration successful" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/v1/auth/login", async (req, res) => {
  try {
    const { email, password } = req.body;
    
    const user = await User.findOne({ email });
    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
      return res.status(401).json({ error: "Invalid credentials" });
    }

    // Generate JWT Token valid for 8 hours
    const token = jwt.sign({ sub: user._id, role: user.role }, JWT_SECRET, { expiresIn: "8h" });
    
    res.json({ token, user: { id: user._id, name: user.name, email: user.email }});
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


// ==========================================
// 2. SECURITY MIDDLEWARE 
// ==========================================
function requireAuth(req, res, next) {
  const header = req.headers.authorization;
  if (!header) return res.status(401).json({ error: "Missing token" });

  const token = header.split(" ")[1];
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded; // Attach user info to the request
    next();
  } catch (err) {
    // Distinguish between expired and invalid so the frontend can redirect to login
    if (err.name === "TokenExpiredError") {
      return res.status(401).json({ error: "Session expired. Please sign in again.", code: "token_expired" });
    }
    res.status(401).json({ error: "Invalid token" });
  }
}


// ==========================================
// 3. MAIN PIPELINE (Apply & Offload to Worker)
// ==========================================
app.post("/api/v1/apply", requireAuth, upload.single("resume"), async (req, res) => {
  try {
    const { applicantName, email, resumeText, jobDescription } = req.body;
    const file = req.file; 

    // We accept EITHER a PDF file OR raw text (useful for debugging)
    if (!file && !resumeText) {
      return res.status(400).json({ error: "Provide a PDF file or 'resumeText' payload." });
    }
    
    if (!jobDescription || jobDescription.trim().length < 10) {
      // If uploading file fails early, we should clean it up
      if (file) fs.unlinkSync(file.path);
      return res.status(400).json({ error: "A Job Description is required. Paste the JD text." });
    }

    // Step 1: Create a Pending Database Record immediately
    const appRecord = await Application.create({
      applicantName,
      email,
      userId: req.user.sub,
      jobDescription: jobDescription.trim(), // Store the raw JD text
      filePath: file ? file.path : null, // Stored on local disk now
      resumeText: resumeText || null, // Raw text fallback
      status: "pending"
    });

    // Step 2: Push the heavy task to BullMQ (Redis) with Retry Logic -> DLQ
    const job = await jobsQueue.add("process-resume", {
      applicationId: appRecord._id
    }, {
      attempts: 3, // Retry up to 3 times on failure
      backoff: { type: "exponential", delay: 1000 },
      removeOnComplete: true, // Keep memory clean
      removeOnFail: false // Acts as a Dead-Letter-Queue (DLQ) inside Redis
    });

    // Step 3: Update the record with the Queue Job ID
    appRecord.queueJobId = job.id;
    await appRecord.save();

    // Step 4: Respond IMMEDIATELY (Non-blocking) — HTTP 202 Accepted
    res.status(202).json({
      message: "Application queued for asynchronous processing.",
      applicationId: appRecord._id,
      queueJobId: job.id
    });

  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


// ==========================================
// 4. STATUS STREAMING (SSE for real-time updates)
// ==========================================
app.get("/api/v1/status-stream/:applicationId", async (req, res) => {
  const token = req.query.token;
  if (!token) return res.status(401).json({ error: "Missing token" });

  let decoded;
  try {
    decoded = jwt.verify(token, JWT_SECRET);
  } catch (err) {
    return res.status(401).json({ error: "Invalid or expired token" });
  }

  const { applicationId } = req.params;

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();

  try {
    const appRecord = await Application.findById(applicationId);
    if (!appRecord) return res.status(404).end();

    if (appRecord.userId.toString() !== decoded.sub && decoded.role !== "recruiter") {
      return res.status(403).end();
    }

    // Polling fallback to eliminate Pub/Sub race conditions
    const interval = setInterval(async () => {
      try {
        const updated = await Application.findById(applicationId);
        if (updated && (updated.status === "done" || updated.status === "failed")) {
          res.write(`data: ${JSON.stringify(updated)}\n\n`);
          clearInterval(interval);
          res.end();
        } else {
          // Send keep-alive ping so proxy doesn't drop connection
          res.write(":\n\n"); 
        }
      } catch (err) {
        clearInterval(interval);
        res.end();
      }
    }, 1500); // Check DB every 1.5 seconds

    req.on("close", () => {
      clearInterval(interval);
    });

  } catch (err) {
    res.status(500).end();
  }
});


// Start listening
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`[Gateway] Express API Server running on port ${PORT}`);
});
