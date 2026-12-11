'use strict';
// Database layer. Uses libSQL (SQLite-compatible):
//  - Online: a free Turso database (set TURSO_DATABASE_URL + TURSO_AUTH_TOKEN)
//  - On your computer: a local file in ./data (no setup needed)
// Photos are stored inside the database, so the web server itself keeps no files
// (free hosts like Render wipe their disk on every restart).
const path = require('path');
const fs = require('fs');
const { createClient } = require('@libsql/client');

let url = process.env.TURSO_DATABASE_URL;
if (!url) {
  const dir = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
  fs.mkdirSync(dir, { recursive: true });
  url = 'file:' + path.join(dir, 'advertising-engines.db');
}
const client = createClient({ url, authToken: process.env.TURSO_AUTH_TOKEN });
const isRemote = !url.startsWith('file:');

function norm(v) {
  if (typeof v === 'bigint') return Number(v);
  if (v instanceof ArrayBuffer) return Buffer.from(v);
  return v;
}
function rowsOf(rs) { return rs.rows.map(r => Object.fromEntries(rs.columns.map((c, i) => [c, norm(r[i])]))); }
const fix = (args) => args.map(a => a === undefined ? null : typeof a === 'boolean' ? (a ? 1 : 0) : a);

const db = {
  async all(sql, ...args) { return rowsOf(await client.execute({ sql, args: fix(args) })); },
  async get(sql, ...args) { return (await db.all(sql, ...args))[0]; },
  async run(sql, ...args) {
    const r = await client.execute({ sql, args: fix(args) });
    return { changes: r.rowsAffected, lastInsertRowid: r.lastInsertRowid === undefined ? null : Number(r.lastInsertRowid) };
  },
  // Runs several statements as one all-or-nothing transaction: [[sql, ...args], ...]
  async batch(statements) { await client.batch(statements.map(([sql, ...args]) => ({ sql, args: fix(args) })), 'write'); },
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS owner (
  id INTEGER PRIMARY KEY CHECK (id = 1), email TEXT NOT NULL, pass_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY, role TEXT NOT NULL DEFAULT 'owner', lead_id INTEGER,
  expires_at INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), ip TEXT, ua TEXT);
CREATE TABLE IF NOT EXISTS leads (
  id INTEGER PRIMARY KEY AUTOINCREMENT, business_name TEXT NOT NULL, description TEXT, address TEXT,
  is_new_business TEXT, offering_type TEXT, offering_details TEXT, services_wanted TEXT, services_other TEXT,
  contact_name TEXT NOT NULL, contact_business_name TEXT, email TEXT NOT NULL, phone TEXT,
  status TEXT NOT NULL DEFAULT 'new', notes TEXT DEFAULT '', ip TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')), accepted_at TEXT);
CREATE TABLE IF NOT EXISTS campaigns (
  id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id INTEGER REFERENCES leads(id) ON DELETE SET NULL,
  business_name TEXT NOT NULL, description TEXT, goal TEXT, location TEXT, budget TEXT,
  result_json TEXT, raw_text TEXT, error TEXT, status TEXT NOT NULL DEFAULT 'inactive',
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id INTEGER REFERENCES leads(id) ON DELETE CASCADE,
  campaign_id INTEGER REFERENCES campaigns(id) ON DELETE CASCADE,
  original_name TEXT, mime TEXT, size INTEGER, data BLOB, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id INTEGER NOT NULL UNIQUE REFERENCES leads(id) ON DELETE CASCADE,
  monthly_amount_cents INTEGER NOT NULL DEFAULT 0, currency TEXT NOT NULL DEFAULT 'usd',
  processor TEXT NOT NULL DEFAULT 'manual', status TEXT NOT NULL DEFAULT 'not_setup',
  stripe_customer_id TEXT, stripe_subscription_id TEXT, checkout_url TEXT, next_due_date TEXT,
  started_at TEXT, cancelled_at TEXT, updated_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  amount_cents INTEGER NOT NULL, currency TEXT NOT NULL DEFAULT 'usd', method TEXT, reference TEXT, note TEXT,
  stripe_invoice_id TEXT UNIQUE, paid_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS client_accounts (
  lead_id INTEGER PRIMARY KEY REFERENCES leads(id) ON DELETE CASCADE, email TEXT NOT NULL,
  pass_hash TEXT, invite_hash TEXT, invite_expires INTEGER, disabled INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), last_login_at TEXT);
CREATE TABLE IF NOT EXISTS ad_stats (
  id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  campaign_id INTEGER REFERENCES campaigns(id) ON DELETE SET NULL,
  period_label TEXT, start_date TEXT, end_date TEXT,
  impressions INTEGER DEFAULT 0, reach INTEGER DEFAULT 0, clicks INTEGER DEFAULT 0,
  spend_cents INTEGER DEFAULT 0, results INTEGER DEFAULT 0, result_label TEXT, notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id INTEGER REFERENCES leads(id) ON DELETE CASCADE,
  type TEXT, message TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS idx_leads_status ON leads(status);
CREATE INDEX IF NOT EXISTS idx_photos_lead ON photos(lead_id);
CREATE INDEX IF NOT EXISTS idx_photos_campaign ON photos(campaign_id);
CREATE INDEX IF NOT EXISTS idx_payments_lead ON payments(lead_id);
CREATE INDEX IF NOT EXISTS idx_stats_lead ON ad_stats(lead_id);
CREATE INDEX IF NOT EXISTS idx_campaigns_lead ON campaigns(lead_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_client_email ON client_accounts(email);
`;

// ---- Settings (cached in memory; this app runs as a single server) ----
const DEFAULT_SETTINGS = {
  site_name: 'Advertising Engines',
  tagline: 'Tell us about your business — we will help it grow.',
  accent_color: '#ff5a1f',
  public_contact_email: '',
  public_phone: '',
  public_url: '',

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

  portal_enabled: true,
  portal_welcome: 'Welcome to your client dashboard! Here you can see your business details, your ads and how they are performing.',
  portal_show_payments: true,
  portal_show_ad_copy: true,
  portal_invite_days: 7,

  notify_new_lead: false,
  notify_email: '',
  send_confirmation_to_submitter: false,
  smtp_host: '',
  smtp_port: 587,
  smtp_secure: false,
  smtp_user: '',
  smtp_pass: '',
  smtp_from: '',

  currency: 'usd',
  default_monthly_price: 0,
  payment_processor: 'manual',
  stripe_secret_key: '',
  stripe_webhook_secret: '',
  payment_grace_days: 3,

  xai_api_key: '',
  xai_model: 'grok-4',
  grok_send_photos: false,
  grok_extra_instructions: '',

  session_hours: 12,
};
const SECRET_KEYS = ['stripe_secret_key', 'stripe_webhook_secret', 'xai_api_key', 'smtp_pass'];

let cache = null;
function getSettings() {
  if (!cache) throw new Error('Database not initialized');
  return { ...cache };
}
async function setSetting(key, value) {
  await db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));
  cache[key] = value;
}
async function logActivity(leadId, type, message) {
  await db.run('INSERT INTO activity (lead_id, type, message) VALUES (?, ?, ?)', leadId ?? null, type, message);
}

async function init() {
  await client.execute('PRAGMA foreign_keys = ON');
  await client.executeMultiple(SCHEMA);
  cache = { ...DEFAULT_SETTINGS };
  for (const row of await db.all('SELECT key, value FROM settings')) {
    try { cache[row.key] = JSON.parse(row.value); } catch { cache[row.key] = row.value; }
  }
}

module.exports = { db, init, isRemote, DEFAULT_SETTINGS, SECRET_KEYS, getSettings, setSetting, logActivity };
