const { callOpenRouter } = require('../utils/ai');
const { extractJSON } = require('../utils/jsonSanitizer');

async function cleanWithAI(data) {
  const prompt = `
  STRICT TASK: Analyze the raw scraped data for a startup opportunity and extract it into a clean JSON structure.
  
  SCRAPED TITLE: ${data.title}
  SCRAPED TEXT: ${data.description}

  ### GOLDEN EXAMPLE FOR STYLE AND DETAIL:
  Input: "FutureX AI – Campus Fund. Upto ₹8.5 Cr funding for student startups in AI. Apply by Apr 10. Masterclasses included."
  Output: {
    "title": "FutureX AI Campus Fund",
    "sector": "AI / DeepTech",
    "amount": "Up to ₹8.5 Cr",
    "deadline": "April 10, 2026",
    "location": "India",
    "type": "Grant / Equity",
    "summary": "India's biggest platform for student-led AI startups providing investment and masterclasses.",
    "eligibility": ["Student-led (UG/PG/Research)", "Graduates from 2023 onwards", "Min 25% equity held by founders"],
    "benefits": ["Investment up to $1M", "Google Cloud Credits", "Workshops and Masterclasses"]
  }

  ### NOW PROCESS THIS DATA:
  Return ONLY valid JSON with these keys:
  {
    "title": "string",
    "sector": "string",
    "amount": "string (extract exact amount if present, else 'Variable')",
    "deadline": "string",
    "location": "string",
    "type": "string",
    "summary": "string",
    "eligibility": ["array of strings"],
    "benefits": ["array of strings (extract specific perks like credits, mentorship, etc.)"]
  }
  `;

  let resText;
  try {
    resText = await callOpenRouter(prompt);
  } catch (err) {
    console.warn("⚠️  AI Service unavailable. Using raw data fallback for:", data.title);
    return {
      title: data.title.split(/active/i)[0].trim(),
      summary: data.description.substring(0, 160).trim() + "...",
      sector: "All Sectors",
      deadline: "Rolling",
      location: "India",
      type: "Grant",
      eligibility: ["Details available on program page."]
    };
  }

  try {
    const processed = extractJSON(resText);
    if (!processed) throw new Error("AI failed to return valid JSON");
    
    return processed;
  } catch (err) {
    console.warn("AI Cleaner JSON Parse Error. Using heuristic fallback. Response was:", resText?.substring(0, 50) + "...");
    // Fallback: Return original data but try to clean the title manually
    let fallbackElig = ["Details available on program page."];
    if (data.description && data.description.length > 50) {
      // Heuristic: Extract first 2-3 sentences as a bullet
      const snippet = data.description.split(/[.!?]/).filter(s => s.trim().length > 20).slice(0, 2);
      if (snippet.length > 0) fallbackElig = snippet.map(s => s.trim());
    }

    const fallback = { 
      ...data,
      sector: "All Sectors",
      type: "Grant",
      deadline: "Rolling",
      location: "India",
      eligibility: fallbackElig
    };
    fallback.title = data.title
      .split(/(active|apply now|learn more|active)/i)[0] // Stop at first UI noise word
      .replace(/\s+/g, ' ')
      .trim();
    return fallback;
  }
}

/**
 * Specifically structures raw scraped detail text into 4 distinct sections.
 * Optimized for Removing noise (95% off, Loading, etc.) and Categorizing content.
 */
async function formatDetailedContent(rawText) {
  const prompt = `
  STRICT TASK: Partition the following MESSY scraped text into a professional, structured JSON format.
  Remove any internal noise like "95% off", "Loading...", "Exclusive deals", or "Social media icons".
  
  SCRAPED TEXT:
  ${rawText}

  RETURN ONLY VALID JSON WITH THESE EXACT KEYS:
  {
    "about": "2-3 professional sentences overviewing the opportunity.",
    "eligibility": ["bullet point 1", "bullet point 2"],
    "benefits": ["funding amount/award", "other perks"],
    "official_deadline": "string (readable)"
  }
  
  Do not include markdown blocks or conversational preamble. Only output the raw JSON object.
  `;

  try {
    const resText = await callOpenRouter(prompt);
    const cleanJson = extractJSON(resText);
    if (!cleanJson) throw new Error("No JSON found");
    
    return cleanJson;
  } catch (err) {
    console.error("formatDetailedContent Error:", err);
    // Generic fallback if AI fails
    return {
       about: "Details are available on the official program page. Please view the link for full context.",
       eligibility: ["See official link for criteria."],
       benefits: ["See official link for funding details."],
       how_to_apply: ["Visit the provider website to start your application."],
       official_deadline: "Check official link"
    };
  }
}

module.exports = { cleanWithAI, formatDetailedContent };
