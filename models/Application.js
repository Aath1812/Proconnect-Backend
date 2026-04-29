/**
 * models/Application.js
 * 
 * Purpose: Stores details about a submitted resume. 
 * Why it's needed: The API Gateway creates this document first, then passes its ID 
 * to the Worker. The Worker parses the PDF, calculates the score, and updates this document.
 */

const mongoose = require("mongoose");

const ResumeFileSchema = new mongoose.Schema(
  {
    data: { type: Buffer, required: true },
    contentType: { type: String, default: "application/pdf" },
    originalName: { type: String, default: null },
    size: { type: Number, default: null }
  },
  { _id: false }
);

const ApplicationSchema = new mongoose.Schema(
  {
    applicantName: { type: String, required: true, trim: true },
    email: { type: String, required: true, lowercase: true, trim: true },
    
    // Legacy local-disk path support for older queued jobs/local-only deployments.
    filePath: { type: String, default: null },

    // PDF payload for async workers in cloud deployments where services do not share disk.
    // Multer caps this at 5 MB, keeping it safely under MongoDB's 16 MB document limit.
    resumeFile: { type: ResumeFileSchema, default: null },

    // The raw Job Description text pasted by the recruiter (replaces hardcoded jobId)
    jobDescription: { type: String, required: true },
    
    // The extracted text from the PDF (Populated by the worker)
    resumeText: { type: String, default: null },

    // Tracking the lifecycle: pending -> processing -> done / failed
    status: { 
      type: String, 
      enum: ["pending", "processing", "done", "failed"], 
      default: "pending" 
    },
    
    // The final calculated score out of 100
    score: { type: Number, default: null },
    
    // The BullMQ Task ID for debugging
    queueJobId: { type: String, default: null },

    // Links this application to the User who submitted it
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },

    // The dynamically extracted keywords from the JD (populated by the worker's AI extraction)
    extractedKeywords: [{ skill: String, weight: Number }],

    // The breakdown of how the final score was calculated
    analysis: {
      presenceScore: { type: Number, default: 0 },   // Weight of matching keywords
      sectionScore: { type: Number, default: 0 },    // Weight of keywords in EXPERIENCE section
      durationScore: { type: Number, default: 0 },   // Weight of years of experience
      matchedKeywords: [String],                     // Used for the Heatmap UI (Green)
      missingKeywords: [String],                     // Used for the Heatmap UI (Red)
      yearsOfExperience: { type: Number, default: 0 }
    },

    // AI feedback from Hugging Face (Always generated for actionable tips)
    suggestions: [String],
  },
  { timestamps: true }
);

// Index by status and userId for fast polling
ApplicationSchema.index({ userId: 1, status: 1 });

module.exports = mongoose.models.Application || mongoose.model("Application", ApplicationSchema);
