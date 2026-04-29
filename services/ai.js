/**
 * services/ai.js
 * 
 * Purpose: Connects to Hugging Face Open-Source AI (Qwen 2.5) for two tasks:
 *   1. extractKeywordsFromJD() — Dynamically extracts skills & weights from any raw Job Description.
 *   2. suggest() — Provides actionable resume improvement feedback to the candidate.
 * 
 * Why it's needed: Instead of hardcoding job roles into the database, we let the AI
 * intelligently parse any recruiter-provided JD on-the-fly, making the engine universal.
 */

const { HfInference } = require("@huggingface/inference");
const crypto = require("crypto");

let hfClient = null;

// In-memory cache: same JD text always produces the same keywords.
// Key = SHA-256 hash of the JD text. Value = extracted keywords array.
const jdKeywordCache = new Map();

function getClient() {
  if (!hfClient && process.env.HUGGINGFACE_API_KEY) {
    hfClient = new HfInference(process.env.HUGGINGFACE_API_KEY);
  }
  return hfClient;
}

// ==========================================
// 1. DYNAMIC KEYWORD EXTRACTION FROM JD
// ==========================================
async function extractKeywordsFromJD(jdText) {
  const hf = getClient();

  // --- Determinism Cache ---
  // Hash the JD text so the same JD always returns the exact same keywords.
  // This is the primary fix for fluctuating scores.
  const jdHash = crypto.createHash("sha256").update(jdText.trim()).digest("hex");
  if (jdKeywordCache.has(jdHash)) {
    console.log(`[AI] JD cache hit — returning cached keywords.`);
    return jdKeywordCache.get(jdHash);
  }

  // Fallback: If no AI key, use a naive extraction from the JD text itself
  if (!hf) {
    console.warn("[AI] No API key. Falling back to naive keyword extraction.");
    const result = naiveFallbackExtraction(jdText);
    jdKeywordCache.set(jdHash, result);
    return result;
  }

  const prompt = `You are a recruiter. Read the text below and determine if it is a real Job Description for a role.

Text:
"""
${jdText.substring(0, 1500)}
"""

If the text is NOT a real job description (e.g. it is random text, a question, a sentence, or unrelated content), return exactly: []

If it IS a real job description, extract the top 8 most important skills/requirements required. Return ONLY a valid JSON array where each element has "skill" (string) and "weight" (number 1-3, where 3 is most critical).
Example: [{"skill":"Python","weight":3},{"skill":"Docker","weight":2}]

Rules:
- Extract real skills, tools, frameworks, and requirements.
- Do NOT include soft skills like "communication" or "teamwork".
- Do NOT include any text before or after the JSON array.
- Return between 8 and 12 skills, or [] if the text is not a valid JD.`;

  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      console.log(`[AI] Extracting JD keywords (attempt ${attempt}/3)...`);

      const result = await hf.chatCompletion({
        model: "Qwen/Qwen2.5-7B-Instruct",
        messages: [{ role: "user", content: prompt }],
        max_tokens: 400,
        temperature: 0,   // Zero temperature = fully deterministic output
        seed: 42          // Fixed seed pins the random state for identical inputs
      });

      const raw = result.choices[0].message.content.trim();
      
      // Extract JSON array from the response (handles cases where model wraps in markdown)
      const jsonMatch = raw.match(/\[[\s\S]*\]/);
      if (!jsonMatch) throw new Error("No JSON array found in AI response");

      const keywords = JSON.parse(jsonMatch[0]);

      // Validate structure
      if (!Array.isArray(keywords) || keywords.length === 0) {
        throw new Error("Empty or invalid keywords array");
      }

      const validated = keywords
        .filter(k => k.skill && typeof k.skill === "string" && typeof k.weight === "number")
        .map(k => ({ skill: k.skill.trim(), weight: Math.min(Math.max(k.weight, 1), 3) }));

      if (validated.length === 0) throw new Error("No valid keywords after validation");

      console.log(`[AI] Extracted ${validated.length} keywords: ${validated.map(k => k.skill).join(", ")}`);
      
      // Store in cache before returning
      jdKeywordCache.set(jdHash, validated);
      return validated;

    } catch (err) {
      console.warn(`[AI] Keyword extraction attempt ${attempt} failed: ${err.message}`);

      if (attempt < 3) {
        await new Promise(res => setTimeout(res, 3000));
      } else {
        console.log("[AI] All keyword extraction retries exhausted. Using naive fallback.");
        const result = naiveFallbackExtraction(jdText);
        jdKeywordCache.set(jdHash, result);
        return result;
      }
    }
  }
}

/**
 * Naive fallback: If AI is completely unavailable, scan the JD text for
 * known technical terms. Returns [] if none found — no fake generic terms.
 */
function naiveFallbackExtraction(jdText) {
  const commonTech = [
    "javascript", "typescript", "python", "java", "go", "rust", "ruby", "php", "swift", "kotlin",
    "react", "angular", "vue", "next.js", "node.js", "express", "django", "flask", "spring",
    "mongodb", "postgresql", "mysql", "redis", "elasticsearch", "dynamodb",
    "docker", "kubernetes", "aws", "azure", "gcp", "terraform", "jenkins", "ci/cd",
    "rest", "graphql", "grpc", "microservices", "kafka", "rabbitmq",
    "git", "linux", "nginx", "c++", "c#", ".net", "sql", "nosql", "html", "css",
    "machine learning", "deep learning", "tensorflow", "pytorch"
  ];

  const lower = jdText.toLowerCase();
  const found = commonTech.filter(t => lower.includes(t));

  // If no known tech terms found, this is not a valid JD — return empty.
  if (found.length === 0) {
    console.log("[AI] Naive fallback: no common terms found in JD text. Returning empty.");
    return [];
  }

  return found.slice(0, 8).map((skill, i) => ({
    skill: skill.charAt(0).toUpperCase() + skill.slice(1),
    weight: i < 3 ? 3 : 2
  }));
}


// ==========================================
// 2. AI CANDIDATE FEEDBACK (Suggestions)
// ==========================================
async function suggest(analysis, finalScore) {
  const hf = getClient();
  if (!hf) return ["AI feedback unavailable — API Key missing."];

  let promptObjective = "";
  if (finalScore === 100) {
    promptObjective = "The candidate scored a perfect 100! Suggest advanced ways they can stand out.";
  } else if (finalScore >= 70) {
    promptObjective = "The candidate passed! Give precise tips on how they can maximize their score to a perfect 100.";
  } else if (finalScore > 30) {
    promptObjective = "The candidate is close to passing but fell short. Suggest the most critical skills they must add.";
  } else {
    promptObjective = "The candidate scored very low. Provide structural advice to rewrite their resume.";
  }

  const systemMessage = `You are an expert recruiter reviewing a resume.
Current ATS Score: ${finalScore}/100
Missing Skills: ${analysis.missingKeywords.join(", ") || "None"}
Matched Skills: ${analysis.matchedKeywords.join(", ") || "None"}
Years of exp detected: ${analysis.yearsOfExperience}

Task: ${promptObjective}
Provide exactly 3 concise bullet points. Start each bullet point with a dash (-). Do not include any other conversational text or headers.`;

  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      console.log(`[AI] Generating feedback (attempt ${attempt}/3)...`);
      
      const result = await hf.chatCompletion({
        model: "Qwen/Qwen2.5-7B-Instruct",
        messages: [{ role: "user", content: systemMessage }],
        max_tokens: 150,
        temperature: 0.3
      });

      const generatedText = result.choices[0].message.content.trim();

      return generatedText
        .split("\n")
        .filter(line => line.trim().startsWith("-"))
        .map(line => line.replace(/^-/, "").trim());
        
    } catch (err) {
      console.warn(`[AI] Feedback attempt ${attempt} failed: ${err.message}`);
      
      if ((err.message.includes("503") || err.message.includes("429")) && attempt < 3) {
        const waitTime = 5; 
        console.log(`[AI] Model loading or rate-limited. Waiting ${waitTime}s...`);
        await new Promise(res => setTimeout(res, waitTime * 1000));
      } else if (attempt === 3) {
        console.log(`[AI] All feedback retries exhausted. Sending fallback data.`);
        if (finalScore === 100) return ["Your technical keywords perfectly match expectations.", "Link directly to deployed projects or open-source PRs.", "Emphasize quantifiable achievements metrics."];
        if (finalScore >= 70) return [`Explicitly adding ${analysis.missingKeywords[0] || "remaining skills"} will push you to a 100.`, "Ensure all your years of experience are mathematically visible.", "Consider fine-tuning your project bullet points."];
        if (finalScore > 30) return [`Add ${analysis.missingKeywords[0] || "core skills"} to your resume.`, "Restructure your experience section to clearly connect skills with employment.", "Highlight advanced architectures."];
        return [`Your resume currently lacks fundamental keywords. Consider studying ${analysis.missingKeywords[0] || "the core requirements"}.`, "Ensure you have a dedicated 'Skills' section.", "Rewrite experience so the parser can properly extract the duration."];
      }
    }
  }
}

module.exports = { extractKeywordsFromJD, suggest };
