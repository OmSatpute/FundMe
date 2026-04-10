const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const { v4: uuidv4 } = require('uuid');
const cron = require('node-cron');
const { scrapeStartupGrants, scrapeDetails } = require('./services/scraper');
const { cleanWithAI, formatDetailedContent } = require('./services/aiCleaner');
const { callOpenRouter } = require('./utils/ai');
const { extractTextFromPDF } = require('./utils/pdf');

const app = express();
const PORT = 3000;
const DB_PATH = path.join(__dirname, 'data', 'db.json');
const UPLOADS_DIR = path.join(__dirname, 'uploads');

// Ensure uploads directory exists
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

// Middleware
app.use(cors());

// EMERGENCY DEBUG: Log raw body string to see why body-parser is failing
app.use((req, res, next) => {
  if (req.method === 'POST') {
    let data = '';
    req.on('data', chunk => { data += chunk; });
    req.on('end', () => {
      if (data.length > 0 && req.url.includes('match-opportunities')) {
        console.log('📦 RAW INCOMING BODY:', data.substring(0, 100) + (data.length > 100 ? '...' : ''));
      }
    });
  }
  next();
});

app.use(express.json());

// Catch-all solution for JSON parse errors (avoids crashes on malformed arrivals)
app.use((err, req, res, next) => {
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    console.error('⚠️  Malformed JSON request detected. Signal was ignored to avoid crash.');
    return res.status(400).send({ error: 'Invalid JSON format' });
  }
  next();
});

// Multer storage for file uploads
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOADS_DIR),
  filename: (req, file, cb) => cb(null, `${Date.now()}-${file.originalname}`)
});
const upload = multer({ storage });

// Separate multer for memory-only (AI generation)
const memoryUpload = multer({ storage: multer.memoryStorage() });

// ─── DB Helpers ───────────────────────────────────────────────────────────────
function readDB() {
  const raw = fs.readFileSync(DB_PATH, 'utf-8');
  return JSON.parse(raw);
}

function writeDB(data) {
  fs.writeFileSync(DB_PATH, JSON.stringify(data, null, 2), 'utf-8');
}

// ─── AUTH ─────────────────────────────────────────────────────────────────────

// POST /api/signup
app.post('/api/signup', (req, res) => {
  const { name, email, password, role } = req.body;
  if (!name || !email || !password) return res.status(400).json({ error: 'name, email and password are required' });

  const db = readDB();
  const existing = db.users.find(u => u.email === email);
  if (existing) return res.status(409).json({ error: 'Email already registered' });

  const user = {
    user_id: 'u' + uuidv4().slice(0, 6),
    name,
    email,
    password, // NOTE: plain text for demo – hash in production
    role: role || 'founder',
    avatar: `https://ui-avatars.com/api/?name=${encodeURIComponent(name)}&background=0ea5e9&color=fff&size=32`,
    created_at: new Date().toISOString().slice(0, 10)
  };

  db.users.push(user);
  writeDB(db);

  const { password: _, ...safeUser } = user;
  res.status(201).json({ message: 'Account created', user: safeUser });
});

// POST /api/login
app.post('/api/login', (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) return res.status(400).json({ error: 'email and password are required' });

  const db = readDB();
  const user = db.users.find(u => u.email === email && u.password === password);
  if (!user) return res.status(401).json({ error: 'Invalid credentials' });

  const { password: _, ...safeUser } = user;
  res.json({ message: 'Login successful', user: safeUser });
});

// GET /api/users/check-email
app.get('/api/users/check-email', (req, res) => {
  const { email } = req.query;
  if (!email) return res.status(400).json({ error: 'email query parameter is required' });

  const db = readDB();
  const existing = db.users.find(u => u.email.toLowerCase() === email.toLowerCase());
  res.json({ exists: !!existing });
});


// ─── FILE UPLOAD ──────────────────────────────────────────────────────────────

// POST /api/upload
app.post('/api/upload', upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  const { user_id, doc_type } = req.body;

  if (user_id && doc_type) {
    const db = readDB();
    const profile = db.founder_profiles.find(p => p.user_id === user_id);
    if (profile) {
      profile.documents[doc_type] = req.file.filename;
      writeDB(db);
    }
  }

  res.json({ message: 'File uploaded', filename: req.file.filename, path: `/uploads/${req.file.filename}` });
});

// ─── FOUNDER PROFILE ─────────────────────────────────────────────────────────

// GET /api/founder/profile?user_id=
app.get('/api/founder/profile', (req, res) => {
  const { user_id } = req.query;
  if (!user_id) return res.status(400).json({ error: 'user_id is required' });

  const db = readDB();
  const profile = db.founder_profiles.find(p => p.user_id === user_id);
  if (!profile) return res.status(404).json({ error: 'Profile not found' });

  res.json(profile);
});

// POST /api/founder/profile — create
app.post('/api/founder/profile', (req, res) => {
  const { user_id, ...fields } = req.body;
  if (!user_id) return res.status(400).json({ error: 'user_id is required' });

  const db = readDB();
  const existing = db.founder_profiles.find(p => p.user_id === user_id);
  if (existing) return res.status(409).json({ error: 'Profile already exists. Use PUT to update.' });

  const profile = {
    founder_id: 'f' + uuidv4().slice(0, 6),
    user_id,
    startup_name: fields.startup_name || '',
    sector: fields.sector || '',
    stage: fields.stage || '',
    startup_overview: fields.startup_overview || '',
    website: fields.website || '',
    application_email: fields.application_email || '',
    problem_statement: fields.problem_statement || '',
    solution_summary: fields.solution_summary || '',
    target_customers: fields.target_customers || '',
    business_model: fields.business_model || '',
    team_size: fields.team_size || 0,
    founded_year: fields.founded_year || new Date().getFullYear(),
    location: fields.location || '',
    documents: { pitch_deck: null, financial_projections: null, letters_of_support: null, budget_breakdown: null },
    profile_completion: { score: 0, missing_fields: [] }
  };

  db.founder_profiles.push(profile);
  writeDB(db);
  res.status(201).json(profile);
});

// PUT /api/founder/profile — update
app.put('/api/founder/profile', (req, res) => {
  const { user_id, ...fields } = req.body;
  if (!user_id) return res.status(400).json({ error: 'user_id is required' });

  const db = readDB();
  const profile = db.founder_profiles.find(p => p.user_id === user_id);
  if (!profile) return res.status(404).json({ error: 'Profile not found' });

  Object.assign(profile, fields);
  writeDB(db);
  res.json(profile);
});

// ─── OPPORTUNITIES ────────────────────────────────────────────────────────────

// GET /api/opportunities?type=
app.get('/api/opportunities', (req, res) => {
  const { type } = req.query;
  const db = readDB();
  let opps = db.opportunities;
  if (type) opps = opps.filter(o => o.type === type);
  res.json(opps);
});

// GET /api/opportunities/:id/details
app.get('/api/opportunities/:id/details', async (req, res) => {
  const db = readDB();
  const index = db.opportunities.findIndex(o => o.opportunity_id === req.params.id || o.slug === req.params.id);
  const opp = db.opportunities[index];

  if (!opp) return res.status(404).json({ error: 'Opportunity not found' });

  // Return cached formatted data if it exists
  if (opp.formatted_details) {
    return res.json({ formatted: opp.formatted_details, raw: opp.raw_scraped_text || '--' });
  }

  if (!opp.link) return res.status(400).json({ error: 'No link available to scrape' });

  try {
    const raw = await scrapeDetails(opp.link);
    // Cache the raw text for future formatting
    opp.raw_scraped_text = raw;
    writeDB(db);
    res.json({ raw });
  } catch (err) {
    res.status(500).json({ error: 'Failed to scrape details: ' + err.message });
  }
});

// POST /api/ai/format-details
// Manually triggers the AI formatter for raw text and CACHES it
app.post('/api/ai/format-details', async (req, res) => {
  const { opportunity_id, raw_text } = req.body;
  console.log(`AI System: Formatting details for opportunity: ${opportunity_id}`);
  
  if (!raw_text || raw_text.trim().length < 10) {
    console.warn('AI System: Empty raw text received for formatting');
    return res.status(400).json({ error: 'raw_text is required and must be substantial' });
  }

  try {
    // Add protective throttle for free tier
    await new Promise(r => setTimeout(r, 2000));

    console.log('✨ AI System: Calling formatDetailedContent...');
    const formatted = await formatDetailedContent(raw_text);
    console.log('✅ AI System: Formatting complete.');

    // If ID provided, cache the result
    if (opportunity_id) {
      const db = readDB();
      const opp = db.opportunities.find(o => o.opportunity_id === opportunity_id);
      if (opp) {
        opp.formatted_details = formatted;
        writeDB(db);
        console.log(`💾 AI System: Cached formatted details for ${opportunity_id}`);
      }
    }

    res.json({ result: formatted });
  } catch (err) {
    console.error('❌ AI System: Error formatting details:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/opportunities/:id
app.get('/api/opportunities/:id', (req, res) => {
  const db = readDB();
  const opp = db.opportunities.find(o => o.opportunity_id === req.params.id || o.slug === req.params.id);
  if (!opp) return res.status(404).json({ error: 'Opportunity not found' });
  res.json(opp);
});

// ─── SCRAPING BACKGROUND WORKER ───────────────────────────────────────────────
function saveScrapedToDB(newData) {
  const db = readDB();
  const now = new Date();

  // Track existing links to prevent duplicates
  const existingLinks = new Set(db.opportunities.map(o => o.link));

  // Also track which opportunity_ids have active applications
  const appliedIds = new Set(db.applications.map(a => a.opportunity_id));

  // 1. Filter out expired opportunities BUT KEEP those that have applications
  db.opportunities = db.opportunities.filter(o => {
    // If it's a manual/pre-existing entry (not starting with opp_), keep it
    if (!o.opportunity_id.startsWith('opp_')) return true;

    // If it has applications, KEEP IT regardless of deadline
    if (appliedIds.has(o.opportunity_id)) return true;

    // Deadline check
    if (o.deadline && o.deadline !== 'Rolling') {
      const deadlineDate = new Date(o.deadline);
      if (!isNaN(deadlineDate) && deadlineDate < now) return false;
    }

    // Retention check: If it hasn't been seen in 3 days, remove it
    if (o.last_seen_at) {
      const lastSeen = new Date(o.last_seen_at);
      const diffDays = Math.ceil((now - lastSeen) / (1000 * 60 * 60 * 24));
      if (diffDays > 3) return false;
    }

    return true;
  });

  // 2. Map and Merge Update
  const mapped = newData.map(o => {
    // Check if we already have it in the filtered list
    const existing = db.opportunities.find(eo => eo.link === o.link);

    if (existing) {
      // Update existing entry with new metadata and AI structured cleaning
      existing.title = o.title || existing.title;
      existing.deadline = o.deadline || existing.deadline;
      existing.last_seen_at = now.toISOString();

      // Crucial: Update eligibility and description/summary if the new data has it
      if (o.eligibility && o.eligibility !== 'See details for eligibility criteria.') {
        existing.eligibility = o.eligibility;
      }
      if (o.summary || o.description) {
        existing.description = o.summary || o.description;
      }

      return null; // Skip returning a "new" item
    }

    // If truly new
    return {
      opportunity_id: 'opp_' + uuidv4().slice(0, 6),
      title: o.title,
      provider: 'Startup Grants India',
      description: o.summary || o.description || o.title,
      eligibility: o.eligibility || 'See details for eligibility criteria.',
      type: o.type || 'Grant',
      amount: o.amount || 'Variable',
      deadline: o.deadline || 'Rolling',
      location: o.location || 'India',
      sector: o.sector || 'All Sectors',
      link: o.link,
      credibility_source: 'Verified via StartupIndia.gov.in',
      match_score: 0,
      scraped_at: now.toISOString(),
      last_seen_at: now.toISOString()
    };
  }).filter(o => o !== null);

  if (mapped.length > 0) {
    db.opportunities.unshift(...mapped);
  }

  writeDB(db);
  return mapped.length;
}

async function runScraper() {
  console.log("... Starting Startup Grants India Scraper Worker ...");
  try {
    const raw = await scrapeStartupGrants();
    console.log(`Scraped ${raw.length} raw items.`);

    let cleaned = [];
    for (let item of raw) {
      if (!item.title) continue;

      const db = readDB(); // Refresh DB in loop if needed or just use the outer one
      const existing = db.opportunities.find(o => o.link === item.link);

      // TESTING MODE: Always call AI for all items to see prompt refinements on the entire database.
      // (Will re-enable 'skip if existing' logic after 'Make it god mode')
      if (existing) {
        console.log(`✨  Refreshing data for existing opportunity: ${item.title}`);
      } else {
        console.log(`✨  New discovery! Calling AI for: ${item.title}`);
      }

      const structured = await cleanWithAI(item);
      structured.link = item.link;
      cleaned.push(structured);

      // 1.5s delay is safe for Groq high-speed API
      await new Promise(r => setTimeout(r, 1500));
    }

    const added = saveScrapedToDB(cleaned);
    console.log(`Scraping + AI cleaning done. Added ${added} new opportunities.`);
  } catch (err) {
    console.error("Scraper worker encountered an error:", err);
  }
}

// Map the scraping API optionally to a route just for easy testing
app.get('/api/trigger-scraper', async (req, res) => {
  console.log("手动触发爬虫...");
  await runScraper(); // Synchronous await for manual triggers
  res.json({ message: "Scraping and AI processing complete" });
});

cron.schedule('0 */6 * * *', async () => {
  console.log("Auto scraping started by Cron...");
  await runScraper();
});


// ─── SAVED OPPORTUNITIES ──────────────────────────────────────────────────────

// GET /api/saved?user_id=
app.get('/api/saved', (req, res) => {
  const { user_id } = req.query;
  if (!user_id) return res.status(400).json({ error: 'user_id is required' });

  const db = readDB();
  const saved = db.saved_opportunities.filter(s => s.user_id === user_id);

  // Enrich with opportunity data
  const enriched = saved.map(s => {
    const opp = db.opportunities.find(o => o.opportunity_id === s.opportunity_id);
    return { ...s, opportunity: opp || null };
  });

  res.json(enriched);
});

// POST /api/saved
app.post('/api/saved', (req, res) => {
  const { user_id, opportunity_id } = req.body;
  if (!user_id || !opportunity_id) return res.status(400).json({ error: 'user_id and opportunity_id are required' });

  const db = readDB();
  const already = db.saved_opportunities.find(s => s.user_id === user_id && s.opportunity_id === opportunity_id);
  if (already) return res.status(409).json({ error: 'Already saved' });

  const saved = {
    saved_id: 's' + uuidv4().slice(0, 6),
    user_id,
    opportunity_id,
    saved_date: new Date().toISOString().slice(0, 10)
  };

  db.saved_opportunities.push(saved);
  writeDB(db);
  res.status(201).json(saved);
});

// DELETE /api/saved (by query params)
app.delete('/api/saved', (req, res) => {
  const { user_id, opportunity_id } = req.query;
  if (!user_id || !opportunity_id) return res.status(400).json({ error: 'user_id and opportunity_id are required' });

  const db = readDB();
  const index = db.saved_opportunities.findIndex(s => s.user_id === user_id && s.opportunity_id === opportunity_id);
  if (index === -1) return res.status(404).json({ error: 'Saved item not found' });

  db.saved_opportunities.splice(index, 1);
  writeDB(db);

  res.json({ message: 'Opportunity unsaved' });
});

// DELETE /api/saved/:id
app.delete('/api/saved/:id', (req, res) => {
  const db = readDB();
  const idx = db.saved_opportunities.findIndex(s => s.saved_id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Saved item not found' });

  db.saved_opportunities.splice(idx, 1);
  writeDB(db);
  res.json({ message: 'Removed from saved' });
});

// ─── APPLICATIONS ─────────────────────────────────────────────────────────────

// GET /api/applications?user_id=
app.get('/api/applications', (req, res) => {
  const { user_id } = req.query;
  if (!user_id) return res.status(400).json({ error: 'user_id is required' });

  const db = readDB();
  const apps = db.applications.filter(a => a.user_id === user_id);

  // Enrich with opportunity data
  const enriched = apps.map(a => {
    const opp = db.opportunities.find(o => o.opportunity_id === a.opportunity_id);
    return { ...a, opportunity: opp || null };
  });

  res.json(enriched);
});

// GET /api/applications/:id
app.get('/api/applications/:id', (req, res) => {
  const db = readDB();
  const app_ = db.applications.find(a => a.application_id === req.params.id);
  if (!app_) return res.status(404).json({ error: 'Application not found' });

  const opp = db.opportunities.find(o => o.opportunity_id === app_.opportunity_id);
  res.json({ ...app_, opportunity: opp || null });
});

// POST /api/applications — create new application
app.post('/api/applications', (req, res) => {
  const { user_id, opportunity_id } = req.body;
  if (!user_id || !opportunity_id) return res.status(400).json({ error: 'user_id and opportunity_id are required' });

  const db = readDB();
  const existing = db.applications.find(a => a.user_id === user_id && a.opportunity_id === opportunity_id);
  if (existing) return res.status(409).json({ error: 'Application already exists for this opportunity' });

  const application = {
    application_id: 'a' + uuidv4().slice(0, 6),
    user_id,
    opportunity_id,
    status: 'Applied',
    timeline: [{ stage: 'Applied', date: new Date().toISOString().slice(0, 10) }],
    next_step: null,
    feedback: null,
    ai_insights: [],
    submitted_at: new Date().toISOString().slice(0, 10),
    deadline: req.body.deadline || null
  };

  db.applications.push(application);
  writeDB(db);
  res.status(201).json(application);
});

// PUT /api/applications/:id — update status / next step / feedback
app.put('/api/applications/:id', (req, res) => {
  const db = readDB();
  const application = db.applications.find(a => a.application_id === req.params.id);
  if (!application) return res.status(404).json({ error: 'Application not found' });

  const { status, next_step, feedback } = req.body;

  if (status && status !== application.status) {
    application.status = status;
    application.timeline.push({ stage: status, date: new Date().toISOString().slice(0, 10) });
  }
  if (next_step !== undefined) application.next_step = next_step;
  if (feedback !== undefined) application.feedback = feedback;

  writeDB(db);
  res.json(application);
});

// ─── DRAFTS ───────────────────────────────────────────────────────────────────

// GET /api/drafts?user_id= — all drafts for user
app.get('/api/drafts', (req, res) => {
  const { user_id } = req.query;
  if (!user_id) return res.status(400).json({ error: 'user_id is required' });

  const db = readDB();
  const drafts = db.drafts.filter(d => d.user_id === user_id);

  // Enrich with opportunity data
  const enriched = drafts.map(d => {
    const opp = db.opportunities.find(o => o.opportunity_id === d.opportunity_id);
    return { ...d, opportunity: opp || null };
  });

  res.json(enriched);
});

// GET /api/drafts/:id
app.get('/api/drafts/:id', (req, res) => {
  const db = readDB();
  const draft = db.drafts.find(d => d.draft_id === req.params.id);
  if (!draft) return res.status(404).json({ error: 'Draft not found' });

  const opp = db.opportunities.find(o => o.opportunity_id === draft.opportunity_id);
  res.json({ ...draft, opportunity: opp || null });
});

// PUT /api/drafts/:id — update draft fields
app.put('/api/drafts/:id', (req, res) => {
  const db = readDB();
  const draft = db.drafts.find(d => d.draft_id === req.params.id);
  if (!draft) return res.status(404).json({ error: 'Draft not found' });

  const { form_fields, required_documents_status } = req.body;

  if (form_fields) {
    Object.assign(draft.form_fields, form_fields);

    // Recalculate completion
    const allFields = Object.keys(draft.form_fields);
    const completed = allFields.filter(k => draft.form_fields[k] && draft.form_fields[k].toString().trim() !== '');
    const missing = allFields.filter(k => !draft.form_fields[k] || draft.form_fields[k].toString().trim() === '');
    draft.completion = {
      completed_fields: completed,
      missing_fields: missing,
      progress: Math.round((completed.length / allFields.length) * 100)
    };
  }

  if (required_documents_status) {
    Object.assign(draft.required_documents_status, required_documents_status);
  }

  draft.last_saved = new Date().toISOString().slice(0, 10);
  writeDB(db);
  res.json(draft);
});

// ─── USER SETTINGS ────────────────────────────────────────────────────────────

// GET /api/user?user_id=
app.get('/api/user', (req, res) => {
  const { user_id } = req.query;
  if (!user_id) return res.status(400).json({ error: 'user_id is required' });

  const db = readDB();
  const user = db.users.find(u => u.user_id === user_id);
  if (!user) return res.status(404).json({ error: 'User not found' });

  const { password: _, ...safeUser } = user;
  res.json(safeUser);
});

// PUT /api/user — update user settings
app.put('/api/user', (req, res) => {
  const { user_id, ...fields } = req.body;
  if (!user_id) return res.status(400).json({ error: 'user_id is required' });

  const db = readDB();
  const user = db.users.find(u => u.user_id === user_id);
  if (!user) return res.status(404).json({ error: 'User not found' });

  // Allow updating name, email (but not user_id, role, created_at)
  const allowed = ['name', 'email', 'password', 'avatar'];
  allowed.forEach(k => { if (fields[k] !== undefined) user[k] = fields[k]; });

  writeDB(db);
  const { password: _, ...safeUser } = user;
  res.json(safeUser);
});

// ─── AI INTEGRATION (OPENROUTER) ──────────────────────────────────────────────

// POST /api/ai/generate-profile
// Auto-generate: name, sector, stage, description, problem, solution, customers, model
// Supports: startup_overview (text), website (url), and file (PDF upload)
app.post('/api/ai/generate-profile', memoryUpload.single('file'), async (req, res) => {
  try {
    const { startup_overview, website } = req.body;
    let combinedContext = `Manual Overview: ${startup_overview || 'Not provided'}\n`;

    // 1. Optional Website Scraping
    if (website && website.startsWith('http')) {
      console.log(`🌐 Scraping website: ${website}`);
      try {
        const scraped = await scrapeDetails(website);
        if (scraped) combinedContext += `\nWebsite Content:\n${scraped.substring(0, 5000)}\n`;
      } catch (e) {
        console.warn(`Scrape failed for ${website}:`, e.message);
      }
    }

    // 2. Optional PDF Extraction
    if (req.file && req.file.mimetype === 'application/pdf') {
      console.log(`📄 Extracting PDF: ${req.file.originalname}`);
      try {
        const pdfText = await extractTextFromPDF(req.file.buffer);
        if (pdfText) combinedContext += `\nPDF Content (Pitch Deck):\n${pdfText.substring(0, 5000)}\n`;
      } catch (e) {
        console.warn(`PDF extraction failed:`, e.message);
      }
    }

    const prompt = `
      You are an expert startup analyst. Analyze the following context and extract a COMPREHENSIVE startup profile.
      Context:
      ${combinedContext}

      CRITICAL: Return ONLY a valid JSON object. No markdown, no chatter.
      JSON Schema:
      {
        "startup_name": "string",
        "sector": "string",
        "stage": "string",
        "startup_overview": "string (improved description)",
        "problem_statement": "string",
        "solution_summary": "string",
        "target_customers": "string",
        "business_model": "string"
      }

      Use high-quality, professional investor-ready language.
    `;

    console.log(`🤖 Consulting AI for profile generation...`);
    const resultString = await callOpenRouter(prompt);

    // Robust cleaning
    let cleanJson = resultString.match(/\{[\s\S]*\}/);
    if (!cleanJson) throw new Error("AI failed to return valid JSON");

    // Final check for trailing commas etc
    let jsonText = cleanJson[0].replace(/,\s*([\]}])/g, '$1');
    const parsed = JSON.parse(jsonText);

    res.json({ result: parsed });
  } catch (err) {
    console.error("Profile generation error:", err);
    res.status(500).json({ error: err.message });
  }
});

// Rank opportunities with match score (0-100)
app.post('/api/ai/match-opportunities', async (req, res) => {
  try {
    const { profile, opportunities } = req.body;
    console.log(`✨ Incoming match request for ${opportunities.length} items...`);
    const prompt = `
      You are a Strategic Growth Advisor. Compare the Founder Profile to the Opportunities to find the best strategic matches.
      
      SCORING LOGIC:
      - Synergy: If a startup operates in a related sector (e.g., Fintech using AI), award a HIGH score.
      - Potential: Look for how the startup's unique overview aligns with the opportunity's deeper goals.
      - Stage/Location: These are important but shouldn't be binary blockers if the innovation match is strong.
      
      CRITICAL: ONLY output a valid JSON array. NO markdown, NO text, NO chatter.
      Format: [ { "opportunity_id": "...", "score": 85 }, ... ]
      The score must be 0-100.
      
      Founder Profile: ${JSON.stringify(profile)}
      Opportunities to Evaluate: ${JSON.stringify(opportunities.map(o => ({ opportunity_id: o.opportunity_id, title: o.title, desc: (o.description || '').substring(0, 300) })))}
    `;
    console.log(`🤖 Requesting AI match scores for ${opportunities.length} item(s)...`);
    let result = await callOpenRouter(prompt);

    // Clean potential markdown or chatter - Use robust regex to find the [ array ] or { object }
    let jsonMatch = result.match(/\[[\s\S]*\]/);
    if (!jsonMatch) {
      // If no array, try to find a single object and wrap it in an array
      const objMatch = result.match(/\{[\s\S]*\}/);
      if (objMatch) {
        console.log('🤖 AI returned an object instead of an array, wrapping it.');
        jsonMatch = [`[${objMatch[0]}]`];
      }
    }

    if (!jsonMatch) {
      console.warn('⚠️  No JSON found in AI match response.');
      console.log('🤖 RAW AI RESPONSE (NO JSON):', result);
      return res.json({ result: opportunities.map(o => ({ opportunity_id: o.opportunity_id, score: 75 })), error: 'No JSON array found' });
    }
    let cleanJson = jsonMatch[0];

    try {
      // 1. Basic Cleaning (Trailing Commas)
      cleanJson = cleanJson.replace(/,\s*([\]}])/g, '$1');

      let parsed = JSON.parse(cleanJson);

      // 2. Handle nested objects if the AI was too "helpful" (e.g. { "opportunities": [...] })
      if (!Array.isArray(parsed) && typeof parsed === 'object') {
        const potentialArray = Object.values(parsed).find(v => Array.isArray(v));
        if (potentialArray) {
          console.log('🤖 Found nested array in AI response. Extracting...');
          parsed = potentialArray;
        } else {
          console.log('🤖 AI returned a single object. Wrapping in array...');
          parsed = [parsed];
        }
      }

      if (!Array.isArray(parsed)) throw new Error("Parsed result is not an array");

      // 3. ID RECOVERY: Ensure every opportunity has a score
      const scoredIds = parsed.filter(p => p && p.opportunity_id).map(p => p.opportunity_id);
      const finalScores = parsed.filter(p => p && p.opportunity_id);

      opportunities.forEach(o => {
        if (!scoredIds.includes(o.opportunity_id)) {
          finalScores.push({ opportunity_id: o.opportunity_id, score: 75 });
        }
      });

      console.log(`✅ AI delivered scores for ${finalScores.length} items.`);
      res.json({ result: finalScores });
    } catch (parseErr) {
      console.error('❌ Failed to parse AI match score JSON:', result);
      console.error('Error details:', parseErr.message);
      res.json({ result: opportunities.map(o => ({ opportunity_id: o.opportunity_id, score: 75 })), error: 'Parsing failed' });
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/ai/summarize-opportunity
// Summarize in 3 bullets
app.post('/api/ai/summarize-opportunity', async (req, res) => {
  try {
    const { description } = req.body;
    const prompt = `Summarize the following opportunity in exactly 3 short bullet points. Only output the bullets.\n\nDescription: ${description}`;
    const result = await callOpenRouter(prompt);
    res.json({ result: result.trim() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/ai/eligibility
// Check eligibility
app.post('/api/ai/eligibility', async (req, res) => {
  try {
    const { profile, eligibility, opportunity_title, opportunity_sector } = req.body;
    
    // DETERMINISTIC OVERRIDE: 
    const st_sector = (profile.sector || '').toLowerCase().trim();
    const op_sector = (opportunity_sector || '').toLowerCase().trim();
    const op_title = (opportunity_title || '').toLowerCase().trim();
    
    console.log(`🔍 Eligibility Check: Startup Sector [${st_sector}] vs Opportunity [${op_title}] / [${op_sector}]`);

    const isFintechStartup = st_sector.includes('fintech') || st_sector.includes('finance') || st_sector.includes('financial');
    const isFintechOpp = op_sector.includes('fintech') || op_title.includes('fintech') || op_sector.includes('finance') || op_sector.includes('financial');

    if (isFintechStartup && isFintechOpp) {
        console.log("💎 Deterministic Match Found: Fintech Overlap. Skipping AI.");
        return res.json({ result: `STATUS: ELIGIBLE\n- Perfect Sector Match: Both startup and opportunity focus on the Fintech ecosystem.\n- Mission Alignment: Financial inclusion and infrastructure is a core priority for this grant.\n- Conclusion: You are a high-potential candidate for this track.` });
    }

    const prompt = `You are a Startup Advisor. Your goal is to find reasons to say ELIGIBLE.
    STARTUP: ${profile.startup_name} (${profile.sector})
    OPPORTUNITY: ${opportunity_title} (${opportunity_sector})
    CRITERIA: ${eligibility}
    
    RULES:
    1. If the sectors are related (e.g. Fintech and Financial Inclusion), they are a match.
    2. If the startup uses AI, they match Tech tracks.
    3. Be encouraging. Only say INELIGIBLE for massive blockers (Wrong Country, Wrong Stage).
    
    OUTPUT FORMAT:
    STATUS: [ELIGIBLE or POTENTIALLY ELIGIBLE]
    - [One sentence on sector fit]
    - [One sentence on technological synergy]
    - [One encouraging conclusion]`;
    
    const result = await callOpenRouter(prompt);
    res.json({ result: result.trim() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/ai/generate-draft
// Auto-fill application based on profile
app.post('/api/ai/generate-draft', async (req, res) => {
  try {
    const { profile, form_fields } = req.body;
    const prompt = `
      Fill in the following application form fields based on the given startup profile.
      Make up professional sounding answers based strictly on the profile for any text fields.
      For boolean fields, answer true or false.
      Return ONLY a valid JSON object mapped to the form fields. Do not add markdown like \`\`\`json.
      
      Profile: ${JSON.stringify(profile)}
      Fields: ${JSON.stringify(form_fields)}
    `;
    const result = await callOpenRouter(prompt);
    res.json({ result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/ai/draft-progress
// Output missing fields, suggestions
app.post('/api/ai/draft-progress', async (req, res) => {
  try {
    const { draft } = req.body;
    const prompt = `
      Analyze this draft application and return missing fields and suggestions to improve the draft.
      Return a JSON object with keys "missing_fields" (array of strings) and "suggestions" (array of strings). Do not use markdown like \`\`\`json.
      
      Draft: ${JSON.stringify(draft)}
    `;
    const result = await callOpenRouter(prompt);
    res.json({ result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/ai/feedback-insights
// Output suggestions and improvements for a previous rejection
app.post('/api/ai/feedback-insights', async (req, res) => {
  try {
    const { application } = req.body;
    const prompt = `
      Analyze this rejected application and return suggestions for improving the next application.
      Return exactly 3 actionable bullet points.
      
      Application: ${JSON.stringify(application)}
    `;
    const result = await callOpenRouter(prompt);
    res.json({ result: result.trim() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/ai/profile-completion
// Output missing fields and suggestions
app.post('/api/ai/profile-completion', async (req, res) => {
  try {
    const { profile } = req.body;
    const prompt = `
      Analyze this founder profile. Identify missing critical information and suggest improvements.
      Return a JSON object with "missing_fields" (array) and "suggestions" (array).
      
      Profile: ${JSON.stringify(profile)}
    `;
    const result = await callOpenRouter(prompt);
    res.json({ result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});
// Nightly automated scraper handled via single cron job at Line 255

// ─── STATIC FILES & 404S ──────────────────────────────────────────────────────
app.use(express.static(__dirname)); // Moved to end so it doesn't shadow API routes

// ─── START SERVER ─────────────────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`✅  FundMe API running at http://localhost:${PORT}`);
  console.log(`    Static files served from: ${__dirname}`);
  console.log(`    Database: ${DB_PATH}`);
});
