/**
 * services/score.js
 * 
 * Purpose: Calculates the final score out of 100 for the candidate.
 * Why it's needed: ATS systems rely on algorithms to rank candidates deterministically 
 * instead of using black-box Machine Learning logic.
 * 
 * Our Multi-Factor Formula:
 * 40% Keyword Presence + 40% Sectional Relevance + 20% Duration of Experience
 * 
 * CHANGE: Now accepts dynamic keywords (extracted by AI from raw JD) 
 * instead of fetching hardcoded keywords from MongoDB.
 */

// Experience multiplier: keywords found in the EXPERIENCE section count for more.
const EXP_MULTIPLIER = 1.5;
// Projects multiplier: keywords found in Projects count slightly above Skills (1.0x)
const PROJ_MULTIPLIER = 1.2;

function extractYears(experienceText) {
  if (!experienceText) return 0;
  let totalLogs = 0;
  
  // Look for "5 years", "3+ years", "2.5 yrs"
  const yearRegex = /(\d+(?:\.\d+)?)\+?\s*(?:years?|yrs?)/gi;
  let match;
  while ((match = yearRegex.exec(experienceText)) !== null) {
    totalLogs += parseFloat(match[1]);
  }
  
  // Look for date bounds like "2020 - 2024", "Aug 2018 - Sep 2020", "2018 to Present"
  // Handles en-dashes and em-dashes often used by word processors
  const rangeRegex = /(19\d{2}|20\d{2})\s*(?:-|to|–|—)\s*(?:[a-zA-Z]+\s*)?(19\d{2}|20\d{2}|present|now)/gi;
  while ((match = rangeRegex.exec(experienceText)) !== null) {
    let start = parseInt(match[1]);
    let end = match[2].toLowerCase();
    let endYear = (end === "present" || end === "now") ? new Date().getFullYear() : parseInt(end);
    let diff = endYear - start;
    if (diff > 0 && diff <= 30) totalLogs += diff;
  }
  
  return totalLogs;
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * @param {string} cleanText - The fully cleaned resume text
 * @param {object} segments - Sectioned resume { experience, skills, education, other }
 * @param {Array} dynamicKeywords - AI-extracted keywords [{ skill, weight }]
 */
async function score(cleanText, segments, dynamicKeywords) {
  const analysisOutput = {
    presenceScore: 0, sectionScore: 0, durationScore: 0,
    matchedKeywords: [], missingKeywords: [], yearsOfExperience: 0
  };

  if (!dynamicKeywords || dynamicKeywords.length === 0) {
    return { finalScore: 0, analysis: analysisOutput };
  }

  const fullText = cleanText.toLowerCase();
  const expText = segments.experience.toLowerCase();

  let matchedWeightSum = 0;
  let sectionWeightSum = 0;
  let totalWeightSum = 0;
  let maxSectionWeight = 0; // The max possible section score if everything is 1.5x

  // Loop through all dynamically extracted keywords and check if they exist
  for (const { skill, weight } of dynamicKeywords) {
    // Instead of \b, use custom boundaries since symbols like + and # are not recognized as word boundaries.
    const escapedSkill = escapeRegex(skill.toLowerCase());
    const pattern = new RegExp(`(?<=^|[^a-zA-Z0-9_])${escapedSkill}(?=$|[^a-zA-Z0-9_])`, "i");
    
    totalWeightSum += weight;
    maxSectionWeight += weight * EXP_MULTIPLIER;

    if (pattern.test(fullText)) {
      analysisOutput.matchedKeywords.push(skill);
      matchedWeightSum += weight;

      if (pattern.test(expText)) {
        sectionWeightSum += weight * EXP_MULTIPLIER;
      } else if (pattern.test(segments.projects?.toLowerCase() || "")) {
        sectionWeightSum += weight * PROJ_MULTIPLIER;
      } else {
        sectionWeightSum += weight * 1.0;
      }
    } else {
      analysisOutput.missingKeywords.push(skill);
    }
  }

  // Calculate Factors out of 100
  const presenceScore = totalWeightSum > 0 ? (matchedWeightSum / totalWeightSum) * 100 : 0;
  const sectionScore = maxSectionWeight > 0 ? (sectionWeightSum / maxSectionWeight) * 100 : 0;
  
  const years = extractYears(segments.experience) || extractYears(cleanText);
  // Cap experience at 10 years for a max score
  const durationScore = Math.min(years / 10, 1) * 100;

  analysisOutput.presenceScore = Math.round(presenceScore);
  analysisOutput.sectionScore = Math.round(sectionScore);
  analysisOutput.durationScore = Math.round(durationScore);
  analysisOutput.yearsOfExperience = years;

  // Combine factors using the 40/40/20 weighted formula
  const finalScore = (presenceScore * 0.4) + (sectionScore * 0.4) + (durationScore * 0.2);
  
  return { 
    finalScore: Math.round(finalScore * 100) / 100, // Round to two decimals
    analysis: analysisOutput 
  };
}

module.exports = score;
