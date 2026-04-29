/**
 * background_processor.js
 * 
 * Purpose: The Background Data Processor.
 * Why it's needed: Parsing PDFs and scoring algorithms consume deep CPU resources.
 * By moving this to a dedicated background process, the API Gateway never blocks.
 * Hundreds of applicants can upload resumes instantly.
 */

require("dotenv").config();
const { Worker } = require("bullmq");
const fs = require("fs");
const http = require("http");
const pdfParse = require("pdf-parse");
const connectDB = require("./database");

// --- Models & Services ---
const Application = require("./models/Application");
const clean = require("./services/clean");
const segment = require("./services/segment");
const score = require("./services/score");
const { extractKeywordsFromJD, suggest } = require("./services/ai");

// Boot up MongoDB
connectDB();

console.log("[Worker] Initializing Background Engine...");

if (process.env.WORKER_HEALTH_PORT) {
  http
    .createServer((req, res) => {
      if (req.url === "/health") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "ok", service: "worker" }));
        return;
      }

      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Not found" }));
    })
    .listen(process.env.WORKER_HEALTH_PORT, () => {
      console.log(`[Worker] Health server listening on port ${process.env.WORKER_HEALTH_PORT}`);
    });
}

// The heavy lifting pipeline definition
const worker = new Worker("jobs", async (job) => {
  const { applicationId } = job.data;
  console.log(`\n[Worker] 📥 Picked up task ${job.id} mapping to application ${applicationId}`);

  try {
    // 1. Fetch Application from Database
    const appRecord = await Application.findById(applicationId);
    if (!appRecord) throw new Error("Application record not found in MongoDB.");

    appRecord.status = "processing";
    await appRecord.save();

    // 2. Extract Text (via PDF or Raw JSON)
    let rawText = appRecord.resumeText;
    if (!rawText && appRecord.resumeFile?.data) {
      console.log(`[Worker] Extracting text from uploaded PDF: ${appRecord.resumeFile.originalName || "resume.pdf"}`);
      const fileBuffer = Buffer.from(appRecord.resumeFile.data);
      const pdfData = await pdfParse(fileBuffer);
      rawText = pdfData.text;
      appRecord.resumeText = rawText; // Cache extracted text for debugging/results.
      appRecord.resumeFile = null; // Clear binary payload after parsing.
    } else if (!rawText && appRecord.filePath) {
      console.log(`[Worker] Extracting text from PDF via disk: ${appRecord.filePath}`);
      const fileBuffer = fs.readFileSync(appRecord.filePath);
      const pdfData = await pdfParse(fileBuffer);
      rawText = pdfData.text;
      appRecord.resumeText = rawText; // Cache in DB for debugging
      // Cleanup the disk storage so we don't leak memory/disk space!
      if (fs.existsSync(appRecord.filePath)) fs.unlinkSync(appRecord.filePath);
      appRecord.filePath = null;
    }
    
    if (!rawText) throw new Error("No text or PDF file provided.");

    // 3. Clean Text (Scrub PII, strip garbage characters)
    const activeText = clean(rawText);

    // 4. Segment Text (Slice into Experience, Skills, Education)
    const textSegments = segment(activeText);

    // 5. *** NEW: Dynamically extract keywords from the recruiter's JD using AI ***
    console.log("[Worker] Extracting keywords from Job Description via AI...");
    const dynamicKeywords = await extractKeywordsFromJD(appRecord.jobDescription);
    appRecord.extractedKeywords = dynamicKeywords;

    // Guard: if the JD contained no real technical requirements, reject early
    if (!dynamicKeywords || dynamicKeywords.length === 0) {
      console.warn("[Worker] ⚠️  No skills found in JD. The pasted text is not a valid Job Description.");
      appRecord.status = "failed";
      appRecord.suggestions = ["The Job Description you pasted does not appear to contain any specific requirements. Please paste a real job posting with specific skills or requirements mentioned."];
      await appRecord.save();
      console.log(`[Worker] Task ${job.id} marked as failed: invalid JD.`);
      return;
    }

    // 6. Score Resume (The Multi-Factor Algorithm) using dynamic keywords
    const { finalScore, analysis } = await score(activeText, textSegments, dynamicKeywords);
    appRecord.score = finalScore;
    appRecord.analysis = analysis;

    console.log(`[Worker] Score generated: ${finalScore}/100.`);

    // 7. AI Feedback (Always generate actionable suggestions)
    console.log(`[Worker] Generating AI feedback suggestions...`);
    appRecord.suggestions = await suggest(analysis, finalScore);

    // 8. Save Final Results
    appRecord.status = "done";
    await appRecord.save();

    console.log(`[Worker] ✅ Task ${job.id} completed successfully.`);

  } catch (err) {
    console.error(`[Worker] ❌ Task ${job.id} FAILED: ${err.message}`);
    // Update DB so the user knows it broke
    await Application.findByIdAndUpdate(applicationId, { status: "failed", resumeFile: null }).catch(()=>null);
  }
}, {
  connection: { url: process.env.REDIS_URL || "redis://localhost:6379" },
  concurrency: 5 // Can process 5 PDFs simultaneously 
});

worker.on("ready", () => {
  console.log(`[Worker] 🚀 Ready and listening to Redis queue "jobs" with concurrency of 5.`);
});
