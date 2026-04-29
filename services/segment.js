/**
 * services/segment.js
 * 
 * Purpose: Slices the cleaned resume text into distinct logical sections.
 * Why it's needed: Finding the keyword "Node.js" inside the "Experience" section 
 * is much more valuable than finding it inside the "Hobbies" section.
 * Segmenting the text allows our scoring engine to apply Sectional Weights.
 */

// Common headers found in resumes (Must be standalone lines or all caps)
const SECTION_HEADERS = [
  { key: "experience", regex: /^\s*(?:work\s+|professional\s+|employment\s+|relevant\s+|career\s+)?(?:experience|history|background)\s*:?\s*$/i, text: "EXPERIENCE" },
  { key: "experience", regex: /^\s*(?:internship|internships|work\s+history|professional\s+summary|career\s+summary|summary\s+of\s+experience)\s*:?\s*$/i, text: "INTERNSHIP" },
  { key: "skills",    regex: /^\s*(?:technical\s+|core\s+|key\s+|primary\s+)?skills?(?:\s+&\s+(?:technologies|tools|competencies))?\s*:?\s*$/i, text: "SKILLS" },
  { key: "skills",    regex: /^\s*(?:technologies|tools\s*&\s*technologies|tech\s+stack|technical\s+expertise|competencies)\s*:?\s*$/i, text: "TECHNOLOGIES" },
  { key: "education", regex: /^\s*(?:education(?:al)?|academic\s+(?:background|qualifications?)|qualifications?)\s*:?\s*$/i, text: "EDUCATION" },
  { key: "projects",  regex: /^\s*(?:projects?|personal\s+projects?|key\s+projects?|notable\s+projects?|side\s+projects?|open[\s-]source)\s*:?\s*$/i, text: "PROJECTS" },
];

function segment(cleanText) {
  if (!cleanText) {
    return { experience: "", skills: "", education: "", other: "" };
  }

  const lines = cleanText.split("\n");
  const sections = { experience: [], skills: [], education: [], projects: [], other: [] };
  let activeSection = "other";

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    let isHeader = false;
    for (const { key, regex, text } of SECTION_HEADERS) {
      // If a relatively short line matches exactly, or is fully uppercase and matches the bucket key
      const isExactlyRegex = regex.test(trimmed);
      const isUpperCaseMatch = trimmed === trimmed.toUpperCase() && trimmed.includes(text) && trimmed.length < 50;
      
      if (isExactlyRegex || isUpperCaseMatch) {
        activeSection = key;
        isHeader = true;
        break;
      }
    }

    // Add the text to the currently active section bucket
    if (!isHeader) {
      sections[activeSection].push(trimmed);
    }
  }

  // Join the arrays back into full text blocks
  return {
    experience: sections.experience.join(" "),
    skills: sections.skills.join(" "),
    education: sections.education.join(" "),
    projects: sections.projects.join(" "),
    other: sections.other.join(" "),
  };
}

module.exports = segment;
