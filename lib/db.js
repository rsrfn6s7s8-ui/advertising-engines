'use strict';
const path = require('path');
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'advertising-engines.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS owner (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  email TEXT NOT NULL,
  pass_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  ip TEXT, ua TEXT
);
CREATE TABLE IF NOT EXISTS leads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_name TEXT NOT NULL,
  description TEXT,
  address TEXT,
  is_new_business TEXT,
  offering_type TEXT,
  offering_details TEXT,
  services_wanted TEXT,
  services_other TEXT,
  contact_name TEXT NOT NULL,
  contact_business_name TEXT,
  email TEXT NOT NULL,
  phone TEXT,
  status TEXT NOT NULL DEFAULT 'new',
  notes TEXT DEFAULT '',
  ip TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  accepted_at TEXT
);
CREATE TABLE IF NOT EXISTS photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_id INTEGER REFERENCES leads(id) ON DELETE CASCADE,
  campaign_id INTEGER REFERENCES campaigns(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  original_name TEXT,
  mime TEXT,
  size INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_id INTEGER NOT NULL UNIQUE REFERENCES leads(id) ON DELETE CASCADE,
  monthly_amount_cents INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'usd',
  processor TEXT NOT NULL DEFAULT 'manual',
  status TEXT NOT NULL DEFAULT 'not_setup',
  stripe_customer_id TEXT,
  stripe_subscription_id TEXT,
  checkout_url TEXT,
  next_due_date TEXT,
  started_at TEXT,
  cancelled_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  amount_cents INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'usd',
  method TEXT,
  reference TEXT,
  note TEXT,
  stripe_invoice_id TEXT UNIQUE,
  paid_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS campaigns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_id INTEGER REFERENCES leads(id) ON DELETE SET NULL,
  business_name TEXT NOT NULL,
  description TEXT,
  goal TEXT,
  location TEXT,
  budget TEXT,
  result_json TEXT,
  raw_text TEXT,
  error TEXT,
  status TEXT NOT NULL DEFAULT 'inactive',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_id INTEGER REFERENCES leads(id) ON DELETE CASCADE,
  type TEXT,
  message TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_leads_status ON leads(status);
CREATE INDEX IF NOT EXISTS idx_photos_lead ON photos(lead_id);
CREATE INDEX IF NOT EXISTS idx_photos_campaign ON photos(campaign_id);
CREATE INDEX IF NOT EXISTS idx_payments_lead ON payments(lead_id);
`);

// ---- Settings ----
const DEFAULT_SETTINGS = {
  // Branding / public site
  site_name: 'Advertising Engines',
  tagline: 'Tell us about your business — we will help it grow.',
  accent_color: '#ff5a1f',
  public_contact_email: '',
  public_phone: '',
  public_url: '', // e.g. https://advertisingengines.com (used for Stripe redirect links)

  // Questionnaire
  accepting_submissions: true,
  closed_message: 'We are not accepting new applications right now. Please check back soon!',
  require_photos: false,
  max_photos: 8,
  max_photo_mb: 8,
  service_options: ['Advertising (Meta / social ads)', 'Website design', 'Social media management', 'Branding & logo', 'SEO / Google presence', 'Photo & video content'],
  thank_you_message: 'Thanks! We received your information and will be in touch within 1–2 business days.',
  require_consent: true,
  consent_text: 'I agree that Advertising Engines may contact me about my request and store the information I submitted.',
  submissions_per_hour_per_ip: 5,

  // Notifications (email via any SMTP provider, e.g. Gmail app password)
  notify_new_lead: false,
  notify_email: '',
  send_confirmation_to_submitter: false,
  smtp_host: '',
  smtp_port: 587,
  smtp_secure: false,
  smtp_user: '',
  smtp_pass: '',
  smtp_from: '',

  // Payments
  currency: 'usd',
  default_monthly_price: 0,
  payment_processor: 'manual', // manual | stripe
  stripe_secret_key: '',
  stripe_webhook_secret: '',
  payment_grace_days: 3,

  // AI (Grok via xAI API)
  xai_api_key: '',
  xai_model: 'grok-4',
  grok_send_photos: false,
  grok_extra_instructions: '',

  // Security
  session_hours: 12,
};

const SECRET_KEYS = ['stripe_secret_key', 'stripe_webhook_secret', 'xai_api_key', 'smtp_pass'];

function getSettings() {
  const out = { ...DEFAULT_SETTINGS };
  for (const row of db.prepare('SELECT key, value FROM settings').all()) {
    try { out[row.key] = JSON.parse(row.value); } catch { out[row.key] = row.value; }
  }
  return out;
}
function setSetting(key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, JSON.stringify(value));
}
function logActivity(leadId, type, message) {
  db.prepare('INSERT INTO activity (lead_id, type, message) VALUES (?, ?, ?)').run(leadId ?? null, type, message);
}

module.exports = { db, DATA_DIR, UPLOAD_DIR, DEFAULT_SETTINGS, SECRET_KEYS, getSettings, setSetting, logActivity };
