'use strict';
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');

const { db, init, isRemote, DEFAULT_SETTINGS, SECRET_KEYS, getSettings, setSetting, logActivity } = require('./lib/db');
const auth = require('./lib/auth');
const { stripe, verifyWebhook, STATUS_MAP } = require('./lib/stripe');
const grok = require('./lib/grok');
const mail = require('./lib/mail');

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
const PORT = Number(process.env.PORT) || 3000;
const view = (name) => path.join(__dirname, 'views', name);

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});

// ---------- helpers ----------
const ok = (res, data = {}) => res.json({ ok: true, ...data });
const fail = (res, code, error) => res.status(code).json({ error });
const clean = (v, max = 2000) => String(v ?? '').trim().slice(0, max);
const today = () => new Date().toISOString().slice(0, 10);
const nowSql = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
const addMonth = (d) => { const x = new Date((d || today()) + 'T00:00:00Z'); x.setUTCMonth(x.getUTCMonth() + 1); return x.toISOString().slice(0, 10); };
const cents = (dollars) => Math.round(Number(dollars) * 100);
const int = (v) => Math.max(0, Math.round(Number(String(v ?? '').replace(/[, ]/g, '')) || 0));
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(err => { console.error(err); fail(res, 400, err.message || 'Something went wrong'); });
const isEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

const hits = new Map(); // simple in-memory rate limiter
function rateLimit(key, max, windowMs) {
  const now = Date.now();
  const arr = (hits.get(key) || []).filter(t => now - t < windowMs);
  arr.push(now); hits.set(key, arr);
  return arr.length <= max;
}
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (!v.some(t => now - t < 3600e3)) hits.delete(k); }, 600e3).unref();

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif'];
const uploadMw = (req, res, next) => {
  const s = getSettings();
  multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: (Number(s.max_photo_mb) || 8) * 1024 * 1024, files: Number(s.max_photos) || 8, fields: 40 },
    fileFilter: (req, file, cb) => IMAGE_TYPES.includes(file.mimetype) ? cb(null, true) : cb(new Error('Only image files (JPG, PNG, WEBP, GIF, HEIC) are allowed.')),
  }).array('photos')(req, res, err => {
    if (err) return fail(res, 400, err.code === 'LIMIT_FILE_SIZE' ? `Each photo must be under ${s.max_photo_mb} MB.` : err.code === 'LIMIT_FILE_COUNT' ? `You can upload up to ${s.max_photos} photos.` : err.message);
    next();
  });
};
const savePhoto = (f, leadId, campaignId) => db.run('INSERT INTO photos (lead_id, campaign_id, original_name, mime, size, data) VALUES (?,?,?,?,?,?)',
  leadId, campaignId, clean(f.originalname, 200), f.mimetype, f.size, f.buffer);

const publicBase = (req) => (getSettings().public_url || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');

function effectiveStatus(sub) {
  if (!sub || !sub.status) return 'not_setup';
  if (sub.processor === 'manual' && sub.status === 'active' && sub.next_due_date) {
    const due = new Date(sub.next_due_date + 'T00:00:00Z'); due.setUTCDate(due.getUTCDate() + (Number(getSettings().payment_grace_days) || 0));
    if (due < new Date()) return 'past_due';
  }
  return sub.status;
}
const parseCampaign = (c) => ({ ...c, result: c.result_json ? JSON.parse(c.result_json) : null, result_json: undefined });
function statTotals(rows) {
  const t = rows.reduce((a, r) => ({ impressions: a.impressions + r.impressions, reach: a.reach + r.reach, clicks: a.clicks + r.clicks, spend_cents: a.spend_cents + r.spend_cents, results: a.results + r.results }),
    { impressions: 0, reach: 0, clicks: 0, spend_cents: 0, results: 0 });
  t.ctr = t.impressions ? (t.clicks / t.impressions) * 100 : 0;
  t.cpc_cents = t.clicks ? Math.round(t.spend_cents / t.clicks) : 0;
  t.cost_per_result_cents = t.results ? Math.round(t.spend_cents / t.results) : 0;
  return t;
}
async function portalInfo(leadId) {
  const a = await db.get('SELECT email, pass_hash IS NOT NULL AS has_password, invite_expires, disabled, created_at, last_login_at FROM client_accounts WHERE lead_id = ?', leadId);
  if (!a) return { status: 'none' };
  return { ...a, status: a.disabled ? 'disabled' : a.has_password ? 'active' : (a.invite_expires > Date.now() ? 'invited' : 'invite_expired') };
}

async function leadDetail(id) {
  const lead = await db.get('SELECT * FROM leads WHERE id = ?', id);
  if (!lead) return null;
  lead.services_wanted = JSON.parse(lead.services_wanted || '[]');
  lead.photos = await db.all('SELECT id, original_name, mime, size FROM photos WHERE lead_id = ? AND campaign_id IS NULL ORDER BY id', id);
  const sub = await db.get('SELECT * FROM subscriptions WHERE lead_id = ?', id);
  lead.subscription = sub ? { ...sub, effective_status: effectiveStatus(sub) } : null;
  lead.payments = await db.all('SELECT * FROM payments WHERE lead_id = ? ORDER BY paid_at DESC', id);
  lead.total_paid_cents = lead.payments.reduce((a, p) => a + p.amount_cents, 0);
  lead.activity = await db.all('SELECT * FROM activity WHERE lead_id = ? ORDER BY id DESC LIMIT 50', id);
  lead.campaigns = await db.all('SELECT id, business_name, status, created_at FROM campaigns WHERE lead_id = ? ORDER BY id DESC', id);
  lead.ads_active = lead.campaigns.some(c => c.status === 'active');
  lead.stats = await db.all('SELECT * FROM ad_stats WHERE lead_id = ? ORDER BY COALESCE(start_date, created_at) DESC, id DESC', id);
  lead.stat_totals = statTotals(lead.stats);
  lead.portal = await portalInfo(id);
  return lead;
}

async function clientRows() {
  const rows = await db.all(`
    SELECT l.id, l.business_name, l.contact_name, l.email, l.phone, l.accepted_at, l.created_at,
      s.monthly_amount_cents, s.currency, s.processor, s.status AS sub_status, s.next_due_date, s.checkout_url, s.cancelled_at, s.stripe_subscription_id,
      (SELECT COALESCE(SUM(amount_cents),0) FROM payments p WHERE p.lead_id = l.id) AS total_paid_cents,
      (SELECT MAX(paid_at) FROM payments p WHERE p.lead_id = l.id) AS last_paid_at,
      (SELECT COUNT(*) FROM campaigns c WHERE c.lead_id = l.id AND c.status = 'active') AS active_campaigns,
      (SELECT CASE WHEN a.disabled = 1 THEN 'disabled' WHEN a.pass_hash IS NOT NULL THEN 'active' ELSE 'invited' END FROM client_accounts a WHERE a.lead_id = l.id) AS portal_status
    FROM leads l LEFT JOIN subscriptions s ON s.lead_id = l.id
    WHERE l.status = 'accepted' ORDER BY l.business_name COLLATE NOCASE`);
  return rows.map(r => ({ ...r, effective_status: effectiveStatus(r.sub_status ? { status: r.sub_status, processor: r.processor, next_due_date: r.next_due_date } : null) }));
}

// Creates (or refreshes) a one-time link a client uses to set their portal password.
async function makeInviteLink(req, leadId, email) {
  const token = crypto.randomBytes(24).toString('hex');
  const expires = Date.now() + (Number(getSettings().portal_invite_days) || 7) * 86400e3;
  const clash = await db.get('SELECT lead_id FROM client_accounts WHERE email = ? AND lead_id != ?', email, leadId);
  if (clash) throw new Error('Another client portal already uses this email address. Change the email on this client first.');
  await db.run(`INSERT INTO client_accounts (lead_id, email, invite_hash, invite_expires) VALUES (?, ?, ?, ?)
    ON CONFLICT(lead_id) DO UPDATE SET email = excluded.email, invite_hash = excluded.invite_hash, invite_expires = excluded.invite_expires, disabled = 0`,
    leadId, email, auth.sha256(token), expires);
  return `${publicBase(req)}/portal/setup?token=${token}`;
}

// ---------- Stripe webhook (raw body, before express.json) ----------
app.post('/api/stripe/webhook', express.raw({ type: 'application/json', limit: '1mb' }), wrap(async (req, res) => {
  const s = getSettings();
  const raw = req.body.toString('utf8');
  if (!verifyWebhook(raw, req.get('stripe-signature'), s.stripe_webhook_secret)) return fail(res, 400, 'Invalid signature');
  const obj = JSON.parse(raw).data?.object || {};
  const customer = obj.customer || (obj.object === 'customer' ? obj.id : null);
  if (customer) await syncStripeCustomer(s, customer).catch(e => console.error('[stripe sync]', e.message));
  res.json({ received: true });
}));

app.use(express.json({ limit: '1mb' }));

// ---------- Pages ----------
app.get('/healthz', (req, res) => res.send('ok'));
app.use(express.static(path.join(__dirname, 'public'), { index: 'index.html', extensions: ['html'] }));
app.get('/login', wrap(async (req, res) => (await auth.getSession(req, 'owner')) ? res.redirect('/dashboard') : res.sendFile(view('login.html'))));
app.get('/dashboard', auth.requireOwnerPage, (req, res) => res.sendFile(view('dashboard.html')));
app.get('/portal/login', wrap(async (req, res) => (await auth.clientFromSession(req)) ? res.redirect('/portal') : res.sendFile(view('portal-login.html'))));
app.get('/portal/setup', (req, res) => res.sendFile(view('portal-setup.html')));
app.get('/portal', auth.requireClientPage, (req, res) => res.sendFile(view('portal.html')));

// ---------- Public API ----------
app.get('/api/public/config', (req, res) => {
  const s = getSettings();
  res.json({
    site_name: s.site_name, tagline: s.tagline, accent_color: s.accent_color,
    accepting_submissions: s.accepting_submissions, closed_message: s.closed_message,
    require_photos: s.require_photos, max_photos: s.max_photos, max_photo_mb: s.max_photo_mb,
    service_options: s.service_options, thank_you_message: s.thank_you_message,
    require_consent: s.require_consent, consent_text: s.consent_text,
    public_contact_email: s.public_contact_email, public_phone: s.public_phone, portal_enabled: s.portal_enabled,
  });
});

app.post('/api/public/submit', uploadMw, wrap(async (req, res) => {
  const s = getSettings();
  const b = req.body || {};
  const files = req.files || [];
  if (!s.accepting_submissions) return fail(res, 400, s.closed_message);
  if (b.website) return ok(res); // honeypot: silently drop bots
  if (!rateLimit('submit:' + req.ip, Number(s.submissions_per_hour_per_ip) || 5, 3600e3)) return fail(res, 429, 'Too many submissions. Please try again later.');

  const lead = {
    business_name: clean(b.business_name, 200), description: clean(b.description, 4000), address: clean(b.address, 500),
    is_new_business: ['yes', 'no'].includes(b.is_new_business) ? b.is_new_business : '',
    offering_type: ['services', 'goods', 'both'].includes(b.offering_type) ? b.offering_type : '',
    offering_details: clean(b.offering_details, 4000),
    services_wanted: [].concat(b.services_wanted || []).map(x => clean(x, 100)).filter(x => s.service_options.includes(x) || x === 'Other'),
    services_other: clean(b.services_other, 1000),
    contact_name: clean(b.contact_name, 200), contact_business_name: clean(b.contact_business_name, 200),
    email: clean(b.email, 200).toLowerCase(), phone: clean(b.phone, 40),
  };
  if (!lead.business_name) return fail(res, 400, 'Please enter your business name.');
  if (!lead.description) return fail(res, 400, 'Please describe your business.');
  if (!lead.offering_type) return fail(res, 400, 'Please tell us whether you offer services, goods, or both.');
  if (!lead.services_wanted.length && !lead.services_other) return fail(res, 400, 'Please choose at least one service you want from us.');
  if (!lead.contact_name) return fail(res, 400, 'Please enter your name.');
  if (!isEmail(lead.email)) return fail(res, 400, 'Please enter a valid email address.');
  if (lead.phone && !/^[0-9+()\-.\s]{7,20}$/.test(lead.phone)) return fail(res, 400, 'Please enter a valid phone number (or leave it blank).');
  if (s.require_photos && !files.length) return fail(res, 400, 'Please add at least one photo of your business.');
  if (s.require_consent && b.consent !== 'yes') return fail(res, 400, 'Please agree to be contacted.');
  if (!lead.contact_business_name) lead.contact_business_name = lead.business_name;

  const r = await db.run(`INSERT INTO leads (business_name, description, address, is_new_business, offering_type, offering_details,
    services_wanted, services_other, contact_name, contact_business_name, email, phone, ip) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    lead.business_name, lead.description, lead.address, lead.is_new_business, lead.offering_type, lead.offering_details,
    JSON.stringify(lead.services_wanted), lead.services_other, lead.contact_name, lead.contact_business_name, lead.email, lead.phone, req.ip);
  const id = r.lastInsertRowid;
  for (const f of files) await savePhoto(f, id, null);
  await logActivity(id, 'lead', `New lead submitted: ${lead.business_name}`);

  if (s.notify_new_lead && s.notify_email) mail.trySend(s, {
    to: s.notify_email, subject: `New lead: ${lead.business_name}`,
    text: `${lead.contact_name} (${lead.email}${lead.phone ? ', ' + lead.phone : ''}) submitted ${lead.business_name}.\nServices wanted: ${lead.services_wanted.join(', ')} ${lead.services_other}\n\nOpen your dashboard: ${publicBase(req)}/dashboard`,
  });
  if (s.send_confirmation_to_submitter) mail.trySend(s, { to: lead.email, subject: `We received your info — ${s.site_name}`, text: `Hi ${lead.contact_name},\n\n${s.thank_you_message}\n\n— ${s.site_name}` });
  ok(res, { message: s.thank_you_message });
}));

// ---------- Owner auth ----------
app.post('/api/login', wrap(async (req, res) => {
  if (!rateLimit('login:' + req.ip, 8, 15 * 60e3)) return fail(res, 429, 'Too many login attempts. Wait 15 minutes and try again.');
  const owner = await auth.getOwner();
  if (!owner) return fail(res, 400, 'No owner account exists yet. Set OWNER_EMAIL and OWNER_PASSWORD on the server and restart it.');
  const { email, password } = req.body || {};
  if (String(email || '').trim().toLowerCase() !== owner.email || !auth.verifyPassword(password, owner.pass_hash)) return fail(res, 401, 'Wrong email or password.');
  await auth.createSession(req, res, 'owner');
  ok(res);
}));
app.post('/api/logout', wrap(async (req, res) => { await auth.destroySession(req, res, 'owner'); ok(res); }));

// ---------- Client portal API ----------
app.post('/api/portal/login', wrap(async (req, res) => {
  if (!rateLimit('plogin:' + req.ip, 10, 15 * 60e3)) return fail(res, 429, 'Too many login attempts. Wait 15 minutes and try again.');
  if (!getSettings().portal_enabled) return fail(res, 403, 'The client dashboard is turned off right now.');
  const email = clean(req.body?.email, 200).toLowerCase();
  const a = await db.get(`SELECT a.* FROM client_accounts a JOIN leads l ON l.id = a.lead_id WHERE a.email = ? AND a.disabled = 0 AND l.status = 'accepted'`, email);
  if (!a || !a.pass_hash || !auth.verifyPassword(req.body?.password, a.pass_hash)) return fail(res, 401, 'Wrong email or password.');
  await db.run("UPDATE client_accounts SET last_login_at = datetime('now') WHERE lead_id = ?", a.lead_id);
  await auth.createSession(req, res, 'client', a.lead_id);
  ok(res);
}));
app.post('/api/portal/logout', wrap(async (req, res) => { await auth.destroySession(req, res, 'client'); ok(res); }));

app.get('/api/portal/invite', wrap(async (req, res) => {
  const a = await db.get(`SELECT a.email, a.pass_hash IS NOT NULL AS has_password, l.business_name, l.contact_name FROM client_accounts a JOIN leads l ON l.id = a.lead_id
    WHERE a.invite_hash = ? AND a.invite_expires > ? AND a.disabled = 0`, auth.sha256(String(req.query.token || '')), Date.now());
  if (!a) return fail(res, 404, 'This link is invalid or has expired. Ask us for a new one.');
  ok(res, { ...a, site_name: getSettings().site_name });
}));
app.post('/api/portal/setup', wrap(async (req, res) => {
  if (!rateLimit('psetup:' + req.ip, 10, 15 * 60e3)) return fail(res, 429, 'Too many attempts. Try again later.');
  const pw = String(req.body?.password || '');
  if (pw.length < 8) return fail(res, 400, 'Password must be at least 8 characters.');
  const a = await db.get('SELECT * FROM client_accounts WHERE invite_hash = ? AND invite_expires > ? AND disabled = 0', auth.sha256(String(req.body?.token || '')), Date.now());
  if (!a) return fail(res, 404, 'This link is invalid or has expired. Ask us for a new one.');
  await db.run("UPDATE client_accounts SET pass_hash = ?, invite_hash = NULL, invite_expires = NULL, last_login_at = datetime('now') WHERE lead_id = ?", auth.hashPassword(pw), a.lead_id);
  await db.run("DELETE FROM sessions WHERE role = 'client' AND lead_id = ?", a.lead_id);
  await logActivity(a.lead_id, 'portal', `Client set up their dashboard login (${a.email})`);
  await auth.createSession(req, res, 'client', a.lead_id);
  ok(res);
}));
app.post('/api/portal/forgot', wrap(async (req, res) => {
  const s = getSettings();
  if (!rateLimit('pforgot:' + req.ip, 5, 3600e3)) return fail(res, 429, 'Too many requests. Try again later.');
  const email = clean(req.body?.email, 200).toLowerCase();
  const a = await db.get(`SELECT a.lead_id, l.contact_name FROM client_accounts a JOIN leads l ON l.id = a.lead_id WHERE a.email = ? AND a.disabled = 0 AND l.status = 'accepted'`, email);
  if (a && mail.configured(s)) {
    const link = await makeInviteLink(req, a.lead_id, email);
    mail.trySend(s, { to: email, subject: `Reset your ${s.site_name} password`, text: `Hi ${a.contact_name},\n\nUse this link to choose a new password:\n${link}\n\nIf you didn't ask for this, you can ignore this email.` });
  }
  ok(res, { message: mail.configured(s) ? 'If that email has a dashboard, a reset link is on its way.' : `Please contact ${s.site_name} and we'll send you a new login link.` });
}));

const portal = express.Router();
portal.use(auth.requireClient);
portal.get('/me', wrap(async (req, res) => {
  const s = getSettings();
  const l = await leadDetail(req.client.lead_id);
  const campaigns = (await db.all('SELECT * FROM campaigns WHERE lead_id = ? ORDER BY id DESC', l.id)).map(parseCampaign).map(c => ({
    id: c.id, name: c.result?.campaign_name || c.business_name, status: c.status, created_at: c.created_at, goal: c.goal,
    objective: c.result?.objective, ads: s.portal_show_ad_copy ? (c.result?.ads || []).map(a => ({ primary_text: a.primary_text, headline: a.headline, description: a.description, call_to_action: a.call_to_action })) : [],
  }));
  const sub = l.subscription;
  res.json({
    site: { name: s.site_name, accent_color: s.accent_color, contact_email: s.public_contact_email, phone: s.public_phone, welcome: s.portal_welcome },
    business: {
      business_name: l.business_name, description: l.description, address: l.address, is_new_business: l.is_new_business,
      offering_type: l.offering_type, offering_details: l.offering_details, services_wanted: l.services_wanted, services_other: l.services_other,
      contact_name: l.contact_name, contact_business_name: l.contact_business_name, email: l.email, phone: l.phone, client_since: l.accepted_at,
    },
    photos: l.photos.map(p => ({ id: p.id })),
    ads_active: l.ads_active, campaigns,
    stats: l.stats.map(({ notes, ...r }) => ({ ...r, notes })), stat_totals: l.stat_totals,
    billing: s.portal_show_payments ? {
      status: sub?.effective_status || 'not_setup', monthly_amount_cents: sub?.monthly_amount_cents || 0, currency: sub?.currency || s.currency,
      next_due_date: sub?.next_due_date, pay_url: sub?.status === 'pending' ? sub.checkout_url : null, total_paid_cents: l.total_paid_cents,
      payments: l.payments.map(p => ({ amount_cents: p.amount_cents, currency: p.currency, method: p.method, paid_at: p.paid_at })),
    } : null,
  });
}));
portal.get('/photos/:id', wrap(async (req, res) => {
  const p = await db.get('SELECT mime, data FROM photos WHERE id = ? AND lead_id = ? AND campaign_id IS NULL', Number(req.params.id), req.client.lead_id);
  if (!p) return res.status(404).end();
  res.setHeader('Content-Type', p.mime); res.setHeader('Cache-Control', 'private, max-age=86400'); res.end(p.data);
}));
portal.post('/password', wrap(async (req, res) => {
  const a = await db.get('SELECT * FROM client_accounts WHERE lead_id = ?', req.client.lead_id);
  if (!auth.verifyPassword(req.body?.current_password, a.pass_hash)) return fail(res, 401, 'Current password is incorrect.');
  if (String(req.body?.new_password || '').length < 8) return fail(res, 400, 'New password must be at least 8 characters.');
  await db.run('UPDATE client_accounts SET pass_hash = ? WHERE lead_id = ?', auth.hashPassword(req.body.new_password), a.lead_id);
  ok(res);
}));
app.use('/api/portal', portal);

// ---------- Owner API ----------
const owner = express.Router();
owner.use(auth.requireOwner);

owner.get('/overview', wrap(async (req, res) => {
  const counts = Object.fromEntries((await db.all('SELECT status, COUNT(*) c FROM leads GROUP BY status')).map(r => [r.status, r.c]));
  const clients = await clientRows();
  const billing = clients.filter(c => ['active', 'past_due'].includes(c.effective_status));
  const month = new Date().toISOString().slice(0, 7);
  res.json({
    counts: { new: counts.new || 0, reviewing: counts.reviewing || 0, accepted: counts.accepted || 0, declined: counts.declined || 0 },
    mrr_cents: billing.reduce((a, c) => a + (c.monthly_amount_cents || 0), 0),
    total_collected_cents: (await db.get('SELECT COALESCE(SUM(amount_cents),0) t FROM payments')).t,
    collected_this_month_cents: (await db.get('SELECT COALESCE(SUM(amount_cents),0) t FROM payments WHERE substr(paid_at,1,7) = ?', month)).t,
    past_due: clients.filter(c => c.effective_status === 'past_due').map(c => ({ id: c.id, business_name: c.business_name, monthly_amount_cents: c.monthly_amount_cents })),
    not_setup: clients.filter(c => !c.sub_status || c.sub_status === 'not_setup').map(c => ({ id: c.id, business_name: c.business_name })),
    no_portal: clients.filter(c => !c.portal_status).map(c => ({ id: c.id, business_name: c.business_name })),
    active_clients: billing.length,
    campaigns: await db.get("SELECT COALESCE(SUM(status='active'),0) active, COUNT(*) total FROM campaigns"),
    recent_leads: await db.all('SELECT id, business_name, contact_name, status, created_at FROM leads ORDER BY id DESC LIMIT 6'),
    recent_payments: await db.all('SELECT p.*, l.business_name FROM payments p JOIN leads l ON l.id = p.lead_id ORDER BY p.paid_at DESC LIMIT 6'),
    activity: await db.all('SELECT a.*, l.business_name FROM activity a LEFT JOIN leads l ON l.id = a.lead_id ORDER BY a.id DESC LIMIT 12'),
    currency: getSettings().currency,
  });
}));

owner.get('/leads', wrap(async (req, res) => {
  const statuses = String(req.query.status || 'new,reviewing').split(',').filter(x => ['new', 'reviewing', 'declined', 'accepted'].includes(x));
  if (!statuses.length) return res.json([]);
  const q = `%${clean(req.query.q, 100)}%`;
  const rows = await db.all(`SELECT l.id, l.business_name, l.contact_name, l.email, l.status, l.created_at, l.services_wanted,
      (SELECT COUNT(*) FROM photos p WHERE p.lead_id = l.id AND p.campaign_id IS NULL) AS photo_count
    FROM leads l WHERE l.status IN (${statuses.map(() => '?').join(',')})
    AND (l.business_name LIKE ? OR l.contact_name LIKE ? OR l.email LIKE ?) ORDER BY l.id DESC`, ...statuses, q, q, q);
  res.json(rows.map(r => ({ ...r, services_wanted: JSON.parse(r.services_wanted || '[]') })));
}));
owner.get('/leads/:id', wrap(async (req, res) => { const l = await leadDetail(Number(req.params.id)); l ? res.json(l) : fail(res, 404, 'Not found'); }));

owner.post('/leads/:id/status', wrap(async (req, res) => {
  const id = Number(req.params.id); const status = req.body?.status;
  if (!['new', 'reviewing', 'accepted', 'declined'].includes(status)) return fail(res, 400, 'Invalid status');
  const lead = await db.get('SELECT * FROM leads WHERE id = ?', id);
  if (!lead) return fail(res, 404, 'Not found');
  await db.run(`UPDATE leads SET status = ?, updated_at = datetime('now'), accepted_at = CASE WHEN ? = 'accepted' THEN COALESCE(accepted_at, datetime('now')) ELSE accepted_at END WHERE id = ?`, status, status, id);
  if (status === 'accepted') {
    const s = getSettings();
    await db.run(`INSERT INTO subscriptions (lead_id, monthly_amount_cents, currency, processor, status) VALUES (?, ?, ?, ?, 'not_setup') ON CONFLICT(lead_id) DO NOTHING`,
      id, cents(s.default_monthly_price || 0), s.currency || 'usd', s.payment_processor || 'manual');
  } else {
    await db.run("DELETE FROM sessions WHERE role = 'client' AND lead_id = ?", id); // no portal for non-clients
  }
  const label = { accepted: 'Accepted as a client', reviewing: 'Marked as reviewing', declined: 'Declined', new: 'Moved back to new' }[status];
  await logActivity(id, 'status', `${label}: ${lead.business_name}`);
  ok(res, { lead: await leadDetail(id) });
}));

owner.patch('/leads/:id', wrap(async (req, res) => {
  const id = Number(req.params.id); const b = req.body || {};
  const allowed = ['business_name', 'description', 'address', 'is_new_business', 'offering_type', 'offering_details', 'services_other', 'contact_name', 'contact_business_name', 'email', 'phone', 'notes'];
  for (const k of allowed) if (k in b) await db.run(`UPDATE leads SET ${k} = ?, updated_at = datetime('now') WHERE id = ?`, clean(b[k], 5000), id);
  ok(res, { lead: await leadDetail(id) });
}));
// Related rows are removed explicitly (remote databases don't always enforce ON DELETE CASCADE).
owner.delete('/leads/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  await db.batch([
    ["DELETE FROM sessions WHERE role = 'client' AND lead_id = ?", id], ['DELETE FROM client_accounts WHERE lead_id = ?', id],
    ['DELETE FROM photos WHERE lead_id = ?', id], ['DELETE FROM payments WHERE lead_id = ?', id], ['DELETE FROM subscriptions WHERE lead_id = ?', id],
    ['DELETE FROM ad_stats WHERE lead_id = ?', id], ['DELETE FROM activity WHERE lead_id = ?', id], ['UPDATE campaigns SET lead_id = NULL WHERE lead_id = ?', id],
    ['DELETE FROM leads WHERE id = ?', id],
  ]);
  ok(res);
}));

owner.get('/photos/:id', wrap(async (req, res) => {
  const p = await db.get('SELECT mime, data FROM photos WHERE id = ?', Number(req.params.id));
  if (!p) return res.status(404).end();
  res.setHeader('Content-Type', p.mime || 'application/octet-stream'); res.setHeader('Cache-Control', 'private, max-age=86400'); res.end(p.data);
}));

owner.get('/clients', wrap(async (req, res) => res.json(await clientRows())));

// ---- Client portal management ----
owner.post('/clients/:id/portal-invite', wrap(async (req, res) => {
  const id = Number(req.params.id); const s = getSettings();
  const lead = await db.get("SELECT * FROM leads WHERE id = ? AND status = 'accepted'", id);
  if (!lead) return fail(res, 404, 'Accept this lead as a client first.');
  const email = clean(req.body?.email || lead.email, 200).toLowerCase();
  if (!isEmail(email)) return fail(res, 400, 'Enter a valid email for the client login.');
  const link = await makeInviteLink(req, id, email);
  let emailed = false;
  if (req.body?.send_email) {
    await mail.sendMail(s, { to: email, subject: `Your ${s.site_name} client dashboard`,
      text: `Hi ${lead.contact_name},\n\nYour client dashboard for ${lead.business_name} is ready. Click the link below to choose your password:\n\n${link}\n\nThis link expires in ${s.portal_invite_days} days. After that, log in any time at ${publicBase(req)}/portal/login\n\n— ${s.site_name}` });
    emailed = true;
  }
  await logActivity(id, 'portal', `Client dashboard invite created for ${email}${emailed ? ' (emailed)' : ''}`);
  ok(res, { link, emailed, login_url: `${publicBase(req)}/portal/login`, lead: await leadDetail(id) });
}));
owner.post('/clients/:id/portal-access', wrap(async (req, res) => {
  const id = Number(req.params.id); const disabled = req.body?.disabled ? 1 : 0;
  await db.run('UPDATE client_accounts SET disabled = ? WHERE lead_id = ?', disabled, id);
  if (disabled) await db.run("DELETE FROM sessions WHERE role = 'client' AND lead_id = ?", id);
  await logActivity(id, 'portal', `Client dashboard access ${disabled ? 'turned off' : 'turned on'}`);
  ok(res, { lead: await leadDetail(id) });
}));

// ---- Ad stats (entered by the owner, shown on the client's dashboard) ----
owner.post('/clients/:id/stats', wrap(async (req, res) => {
  const id = Number(req.params.id); const b = req.body || {};
  if (!await db.get('SELECT 1 FROM leads WHERE id = ?', id)) return fail(res, 404, 'Not found');
  const date = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : null;
  const campaignId = b.campaign_id ? Number(b.campaign_id) : null;
  if (campaignId && !await db.get('SELECT 1 FROM campaigns WHERE id = ? AND lead_id = ?', campaignId, id)) return fail(res, 400, 'That campaign is not linked to this client.');
  await db.run(`INSERT INTO ad_stats (lead_id, campaign_id, period_label, start_date, end_date, impressions, reach, clicks, spend_cents, results, result_label, notes)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, id, campaignId, clean(b.period_label, 100), date(b.start_date), date(b.end_date),
    int(b.impressions), int(b.reach), int(b.clicks), Math.max(0, cents(b.spend || 0)), int(b.results), clean(b.result_label, 60), clean(b.notes, 1000));
  await logActivity(id, 'stats', `Ad stats added${b.period_label ? ' for ' + clean(b.period_label, 100) : ''}`);
  ok(res, { lead: await leadDetail(id) });
}));
owner.delete('/stats/:id', wrap(async (req, res) => { await db.run('DELETE FROM ad_stats WHERE id = ?', Number(req.params.id)); ok(res); }));

// ---- Payments ----
owner.get('/payments', wrap(async (req, res) => {
  const s = getSettings();
  res.json({
    clients: await clientRows(),
    payments: await db.all('SELECT p.*, l.business_name FROM payments p JOIN leads l ON l.id = p.lead_id ORDER BY p.paid_at DESC LIMIT 200'),
    processor: s.payment_processor, stripe_connected: !!s.stripe_secret_key, webhook_set: !!s.stripe_webhook_secret,
    currency: s.currency, webhook_url: `${publicBase(req)}/api/stripe/webhook`,
  });
}));

owner.post('/clients/:id/subscription', wrap(async (req, res) => {
  const id = Number(req.params.id); const s = getSettings();
  const lead = await db.get("SELECT * FROM leads WHERE id = ? AND status = 'accepted'", id);
  if (!lead) return fail(res, 404, 'Client not found (accept the lead first).');
  const amount = cents(req.body?.amount);
  const processor = req.body?.processor === 'stripe' ? 'stripe' : 'manual';
  if (!(amount > 0)) return fail(res, 400, 'Enter a monthly amount greater than 0.');
  const existing = await db.get('SELECT * FROM subscriptions WHERE lead_id = ?', id);
  if (existing && ['active', 'past_due', 'pending'].includes(existing.status) && existing.processor === 'stripe' && existing.stripe_subscription_id)
    return fail(res, 400, 'This client already has a live Stripe subscription. Cancel it first to change the price.');

  const fields = { monthly_amount_cents: amount, currency: s.currency || 'usd', processor, cancelled_at: null };
  if (processor === 'manual') {
    const start = /^\d{4}-\d{2}-\d{2}$/.test(req.body?.start_date || '') ? req.body.start_date : today();
    Object.assign(fields, { status: 'active', next_due_date: start, started_at: start, checkout_url: null, stripe_subscription_id: null });
  } else {
    let customerId = existing?.stripe_customer_id;
    if (!customerId) customerId = (await stripe(s.stripe_secret_key, 'POST', '/customers', { email: lead.email, name: lead.business_name, metadata: { lead_id: id, contact_name: lead.contact_name } })).id;
    const base = publicBase(req);
    const session = await stripe(s.stripe_secret_key, 'POST', '/checkout/sessions', {
      mode: 'subscription', customer: customerId, success_url: `${base}/thanks?paid=1`, cancel_url: `${base}/thanks?paid=0`,
      line_items: { 0: { quantity: 1, price_data: { currency: s.currency || 'usd', unit_amount: amount, recurring: { interval: 'month' }, product_data: { name: `${s.site_name} — ${lead.business_name} monthly plan` } } } },
      metadata: { lead_id: id }, subscription_data: { metadata: { lead_id: id } },
    });
    Object.assign(fields, { status: 'pending', stripe_customer_id: customerId, stripe_subscription_id: null, checkout_url: session.url, next_due_date: null });
  }
  const cols = Object.keys(fields);
  if (existing) await db.run(`UPDATE subscriptions SET ${cols.map(c => `${c} = ?`).join(', ')}, updated_at = datetime('now') WHERE lead_id = ?`, ...cols.map(c => fields[c]), id);
  else await db.run(`INSERT INTO subscriptions (lead_id, ${cols.join(', ')}) VALUES (?, ${cols.map(() => '?').join(', ')})`, id, ...cols.map(c => fields[c]));
  await logActivity(id, 'subscription', `Subscription set up (${processor}, ${(amount / 100).toFixed(2)}/mo): ${lead.business_name}`);
  ok(res, { lead: await leadDetail(id) });
}));

owner.post('/clients/:id/email-payment-link', wrap(async (req, res) => {
  const id = Number(req.params.id); const s = getSettings();
  const lead = await db.get('SELECT * FROM leads WHERE id = ?', id);
  const sub = await db.get('SELECT * FROM subscriptions WHERE lead_id = ?', id);
  if (!lead || !sub?.checkout_url) return fail(res, 400, 'No payment link exists for this client yet.');
  await mail.sendMail(s, { to: lead.email, subject: `Your ${s.site_name} subscription`,
    text: `Hi ${lead.contact_name},\n\nWelcome aboard! Please start your monthly plan for ${lead.business_name} (${(sub.monthly_amount_cents / 100).toFixed(2)} ${sub.currency.toUpperCase()}/month) here:\n\n${sub.checkout_url}\n\nThank you,\n${s.site_name}` });
  await logActivity(id, 'subscription', `Payment link emailed to ${lead.email}`);
  ok(res);
}));

owner.post('/clients/:id/payments', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const lead = await db.get('SELECT * FROM leads WHERE id = ?', id);
  if (!lead) return fail(res, 404, 'Not found');
  const amount = cents(req.body?.amount);
  if (!(amount > 0)) return fail(res, 400, 'Enter an amount greater than 0.');
  const paidAt = /^\d{4}-\d{2}-\d{2}$/.test(req.body?.paid_at || '') ? req.body.paid_at + ' 12:00:00' : nowSql();
  await db.run('INSERT INTO payments (lead_id, amount_cents, currency, method, reference, note, paid_at) VALUES (?,?,?,?,?,?,?)',
    id, amount, getSettings().currency, clean(req.body?.method, 50) || 'manual', clean(req.body?.reference, 200), clean(req.body?.note, 500), paidAt);
  const sub = await db.get('SELECT * FROM subscriptions WHERE lead_id = ?', id);
  if (sub && sub.processor === 'manual' && sub.status === 'active') await db.run("UPDATE subscriptions SET next_due_date = ?, updated_at = datetime('now') WHERE lead_id = ?", addMonth(sub.next_due_date || today()), id);
  await logActivity(id, 'payment', `Payment recorded: ${(amount / 100).toFixed(2)} from ${lead.business_name}`);
  ok(res, { lead: await leadDetail(id) });
}));
owner.delete('/payments/:id', wrap(async (req, res) => { await db.run('DELETE FROM payments WHERE id = ?', Number(req.params.id)); ok(res); }));

owner.post('/clients/:id/cancel', wrap(async (req, res) => {
  const id = Number(req.params.id); const s = getSettings();
  const lead = await db.get('SELECT * FROM leads WHERE id = ?', id);
  const sub = await db.get('SELECT * FROM subscriptions WHERE lead_id = ?', id);
  if (!lead || !sub) return fail(res, 404, 'No subscription found for this client.');
  if (sub.processor === 'stripe' && sub.stripe_subscription_id) await stripe(s.stripe_secret_key, 'DELETE', `/subscriptions/${sub.stripe_subscription_id}`);
  await db.run("UPDATE subscriptions SET status = 'cancelled', cancelled_at = datetime('now'), checkout_url = NULL, updated_at = datetime('now') WHERE lead_id = ?", id);
  await logActivity(id, 'subscription', `Subscription cancelled: ${lead.business_name}`);
  ok(res, { lead: await leadDetail(id) });
}));

async function syncStripeCustomer(s, customerId) {
  const sub = await db.get('SELECT * FROM subscriptions WHERE stripe_customer_id = ?', customerId);
  if (!sub) return;
  const list = await stripe(s.stripe_secret_key, 'GET', '/subscriptions', { customer: customerId, status: 'all', limit: 5 });
  const latest = (list.data || []).sort((a, b) => b.created - a.created)[0];
  if (latest) {
    const end = latest.items?.data?.[0]?.current_period_end || latest.current_period_end;
    const status = STATUS_MAP[latest.status] || sub.status;
    await db.run(`UPDATE subscriptions SET stripe_subscription_id = ?, status = ?, next_due_date = ?, started_at = COALESCE(started_at, ?),
      cancelled_at = CASE WHEN ? = 'cancelled' THEN COALESCE(cancelled_at, datetime('now')) ELSE NULL END,
      checkout_url = CASE WHEN ? IN ('active','past_due') THEN NULL ELSE checkout_url END, updated_at = datetime('now') WHERE id = ?`,
      latest.id, status, end ? new Date(end * 1000).toISOString().slice(0, 10) : null, new Date(latest.created * 1000).toISOString().slice(0, 10), status, status, sub.id);
  }
  const invoices = await stripe(s.stripe_secret_key, 'GET', '/invoices', { customer: customerId, status: 'paid', limit: 100 });
  for (const inv of invoices.data || []) {
    if (!inv.amount_paid) continue;
    const paidTs = inv.status_transitions?.paid_at || inv.created;
    const r = await db.run(`INSERT INTO payments (lead_id, amount_cents, currency, method, reference, stripe_invoice_id, paid_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(stripe_invoice_id) DO NOTHING`,
      sub.lead_id, inv.amount_paid, inv.currency, 'stripe', inv.number || inv.id, inv.id, new Date(paidTs * 1000).toISOString().replace('T', ' ').slice(0, 19));
    if (r.changes) await logActivity(sub.lead_id, 'payment', `Stripe payment received: ${(inv.amount_paid / 100).toFixed(2)}`);
  }
}
owner.post('/payments/sync', wrap(async (req, res) => {
  const s = getSettings();
  if (!s.stripe_secret_key) return fail(res, 400, 'Stripe is not connected.');
  const subs = await db.all("SELECT stripe_customer_id FROM subscriptions WHERE processor = 'stripe' AND stripe_customer_id IS NOT NULL");
  for (const sub of subs) await syncStripeCustomer(s, sub.stripe_customer_id);
  ok(res, { synced: subs.length });
}));
owner.post('/payments/processor', wrap(async (req, res) => {
  const b = req.body || {};
  if (b.disconnect) { await setSetting('stripe_secret_key', ''); await setSetting('stripe_webhook_secret', ''); await setSetting('payment_processor', 'manual'); return ok(res); }
  if (b.stripe_secret_key) {
    const key = clean(b.stripe_secret_key, 300);
    if (!/^(sk|rk)_(test|live)_/.test(key)) return fail(res, 400, 'That does not look like a Stripe secret key (it should start with sk_test_ or sk_live_).');
    await stripe(key, 'GET', '/balance'); // validates the key (free, read-only)
    await setSetting('stripe_secret_key', key);
  }
  if (b.stripe_webhook_secret) await setSetting('stripe_webhook_secret', clean(b.stripe_webhook_secret, 300));
  if (b.processor) {
    if (b.processor === 'stripe' && !getSettings().stripe_secret_key) return fail(res, 400, 'Add your Stripe secret key first.');
    await setSetting('payment_processor', b.processor === 'stripe' ? 'stripe' : 'manual');
  }
  ok(res);
}));

// ---- Campaigns ----
async function campaignRow(c) {
  const out = parseCampaign(c);
  out.photos = await db.all('SELECT id, original_name FROM photos WHERE campaign_id = ? ORDER BY id', c.id);
  out.client_name = c.lead_id ? (await db.get('SELECT business_name FROM leads WHERE id = ?', c.lead_id))?.business_name : null;
  return out;
}
async function runGeneration(id) {
  const c = await db.get('SELECT * FROM campaigns WHERE id = ?', id);
  const photos = await db.all('SELECT mime, data FROM photos WHERE campaign_id = ?', id);
  let offering = '', address = '';
  if (c.lead_id) {
    const l = await db.get('SELECT * FROM leads WHERE id = ?', c.lead_id);
    if (l) { offering = [l.offering_type, l.offering_details].filter(Boolean).join(': '); address = l.address || ''; }
  }
  try {
    const out = await grok.generateCampaign(getSettings(), { ...c, offering, address }, photos);
    await db.run("UPDATE campaigns SET result_json = ?, raw_text = ?, error = NULL, updated_at = datetime('now') WHERE id = ?", JSON.stringify(out.json), out.raw, id);
  } catch (e) {
    await db.run("UPDATE campaigns SET error = ?, updated_at = datetime('now') WHERE id = ?", e.message, id);
  }
  return campaignRow(await db.get('SELECT * FROM campaigns WHERE id = ?', id));
}

owner.get('/campaigns', wrap(async (req, res) => {
  const rows = await db.all('SELECT * FROM campaigns ORDER BY id DESC');
  res.json(await Promise.all(rows.map(campaignRow)));
}));
owner.post('/campaigns', uploadMw, wrap(async (req, res) => {
  const b = req.body || {};
  const leadId = b.lead_id ? Number(b.lead_id) : null;
  const name = clean(b.business_name, 200);
  if (!name) return fail(res, 400, 'Business name is required.');
  const r = await db.run('INSERT INTO campaigns (lead_id, business_name, description, goal, location, budget) VALUES (?,?,?,?,?,?)',
    leadId, name, clean(b.description, 5000), clean(b.goal, 300), clean(b.location, 300), clean(b.budget, 200));
  const id = r.lastInsertRowid;
  if (leadId && b.use_lead_photos === 'yes') {
    await db.run(`INSERT INTO photos (lead_id, campaign_id, original_name, mime, size, data)
      SELECT NULL, ?, original_name, mime, size, data FROM photos WHERE lead_id = ? AND campaign_id IS NULL`, id, leadId);
  }
  for (const f of req.files || []) await savePhoto(f, null, id);
  if (leadId) await logActivity(leadId, 'campaign', `Campaign created for ${name}`);
  res.json(await runGeneration(id));
}));
owner.post('/campaigns/:id/regenerate', wrap(async (req, res) => res.json(await runGeneration(Number(req.params.id)))));
owner.patch('/campaigns/:id', wrap(async (req, res) => {
  const id = Number(req.params.id); const b = req.body || {};
  const c = await db.get('SELECT * FROM campaigns WHERE id = ?', id);
  if (!c) return fail(res, 404, 'Not found');
  if (b.status) {
    const status = b.status === 'active' ? 'active' : 'inactive';
    await db.run("UPDATE campaigns SET status = ?, updated_at = datetime('now') WHERE id = ?", status, id);
    if (c.lead_id && status !== c.status) await logActivity(c.lead_id, 'campaign', `Ads turned ${status === 'active' ? 'ON (active)' : 'OFF (inactive)'} for ${c.business_name}`);
  }
  if ('lead_id' in b) await db.run("UPDATE campaigns SET lead_id = ?, updated_at = datetime('now') WHERE id = ?", b.lead_id ? Number(b.lead_id) : null, id);
  for (const k of ['business_name', 'description', 'goal', 'location', 'budget']) if (k in b) await db.run(`UPDATE campaigns SET ${k} = ?, updated_at = datetime('now') WHERE id = ?`, clean(b[k], 5000), id);
  ok(res);
}));
owner.delete('/campaigns/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  await db.batch([['DELETE FROM photos WHERE campaign_id = ?', id], ['UPDATE ad_stats SET campaign_id = NULL WHERE campaign_id = ?', id], ['DELETE FROM campaigns WHERE id = ?', id]]);
  ok(res);
}));

// ---- Settings ----
owner.get('/settings', wrap(async (req, res) => {
  const s = getSettings();
  for (const k of SECRET_KEYS) s[k] = s[k] ? `••••${String(s[k]).slice(-4)}` : '';
  s.owner_email = (await auth.getOwner())?.email;
  s.smtp_configured = mail.configured(getSettings());
  s.portal_login_url = `${publicBase(req)}/portal/login`;
  res.json(s);
}));
owner.put('/settings', wrap(async (req, res) => {
  const b = req.body || {};
  for (const [k, def] of Object.entries(DEFAULT_SETTINGS)) {
    if (!(k in b)) continue;
    let v = b[k];
    if (SECRET_KEYS.includes(k)) { if (!v || String(v).startsWith('••••')) continue; v = clean(v, 500); }
    else if (typeof def === 'boolean') v = !!v;
    else if (typeof def === 'number') { v = Number(v); if (!Number.isFinite(v) || v < 0) continue; }
    else if (Array.isArray(def)) { v = [].concat(v).map(x => clean(x, 100)).filter(Boolean); if (!v.length) continue; }
    else v = clean(v, 2000);
    if (k === 'accent_color' && !/^#[0-9a-f]{6}$/i.test(v)) continue;
    if (k === 'currency') v = String(v).toLowerCase().slice(0, 3);
    if (k === 'max_photos') v = Math.min(Math.max(1, Math.round(v)), 20);
    if (k === 'max_photo_mb') v = Math.min(Math.max(1, v), 10);
    if (k === 'session_hours') v = Math.min(Math.max(1, v), 720);
    if (k === 'portal_invite_days') v = Math.min(Math.max(1, Math.round(v)), 60);
    await setSetting(k, v);
  }
  ok(res);
}));
owner.post('/settings/account', wrap(async (req, res) => {
  const o = await auth.getOwner(); const b = req.body || {};
  if (!auth.verifyPassword(b.current_password, o.pass_hash)) return fail(res, 401, 'Current password is incorrect.');
  const email = clean(b.email, 200) || o.email;
  const pw = b.new_password ? String(b.new_password) : null;
  if (pw && pw.length < 10) return fail(res, 400, 'New password must be at least 10 characters.');
  if (pw) { await auth.setOwner(email, pw); await auth.createSession(req, res, 'owner'); }
  else await db.run('UPDATE owner SET email = ? WHERE id = 1', email.toLowerCase());
  ok(res);
}));
owner.post('/settings/logout-all', wrap(async (req, res) => { await db.run("DELETE FROM sessions WHERE role = 'owner'"); await auth.destroySession(req, res, 'owner'); ok(res); }));
owner.post('/settings/test-email', wrap(async (req, res) => {
  const s = getSettings();
  await mail.sendMail(s, { to: s.notify_email || s.smtp_user, subject: `${s.site_name} test email`, text: 'Your email settings work!' });
  ok(res);
}));
owner.post('/settings/test-grok', wrap(async (req, res) => ok(res, { models: await grok.testKey(getSettings()) })));

owner.get('/export/leads.csv', wrap(async (req, res) => {
  const rows = await db.all('SELECT * FROM leads ORDER BY id');
  const cols = ['id', 'status', 'business_name', 'description', 'address', 'is_new_business', 'offering_type', 'offering_details', 'services_wanted', 'services_other', 'contact_name', 'contact_business_name', 'email', 'phone', 'notes', 'created_at', 'accepted_at'];
  const esc = (v) => { let s = String(v ?? ''); if (/^[=+\-@]/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="leads-${today()}.csv"`);
  res.send([cols.join(','), ...rows.map(r => cols.map(c => esc(r[c])).join(','))].join('\n'));
}));
owner.get('/export/backup.json', wrap(async (req, res) => {
  res.setHeader('Content-Disposition', `attachment; filename="advertising-engines-backup-${today()}.json"`);
  res.json({
    exported_at: new Date().toISOString(),
    leads: await db.all('SELECT * FROM leads'), subscriptions: await db.all('SELECT * FROM subscriptions'),
    payments: await db.all('SELECT * FROM payments'), campaigns: await db.all('SELECT * FROM campaigns'), ad_stats: await db.all('SELECT * FROM ad_stats'),
  });
}));

app.use('/api/owner', owner);
app.use('/api', (req, res) => fail(res, 404, 'Not found'));
app.use((req, res) => res.status(404).sendFile(path.join(__dirname, 'public', 'index.html')));
app.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: 'Server error' }); });

(async () => {
  await init();
  const owner = await auth.getOwner();
  if (process.env.OWNER_EMAIL && process.env.OWNER_PASSWORD && (!owner || process.env.OWNER_RESET === 'true')) {
    await auth.setOwner(process.env.OWNER_EMAIL, process.env.OWNER_PASSWORD);
    console.log(`Owner login ${owner ? 'reset' : 'created'} for ${process.env.OWNER_EMAIL}`);
  }
  app.listen(PORT, () => {
    console.log(`Advertising Engines running on port ${PORT} (${isRemote ? 'Turso database' : 'local database file'})`);
    console.log(`Owner login: /login · Client dashboard: /portal/login`);
  });
  setInterval(() => db.run('DELETE FROM sessions WHERE expires_at < ?', Date.now()).catch(() => {}), 3600e3).unref();
})().catch(err => { console.error('Failed to start:', err); process.exit(1); });
