'use strict';
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');

const { db, UPLOAD_DIR, DEFAULT_SETTINGS, SECRET_KEYS, getSettings, setSetting, logActivity } = require('./lib/db');
const auth = require('./lib/auth');
const { stripe, verifyWebhook, STATUS_MAP } = require('./lib/stripe');
const grok = require('./lib/grok');
const mail = require('./lib/mail');

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
const PORT = Number(process.env.PORT) || 3000;

// Bootstrap owner account from env on first start (only if none exists yet).
if (!auth.getOwner() && process.env.OWNER_EMAIL && process.env.OWNER_PASSWORD) {
  auth.setOwner(process.env.OWNER_EMAIL, process.env.OWNER_PASSWORD);
  console.log(`Owner account created for ${process.env.OWNER_EMAIL}`);
}

// Basic security headers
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
const addMonth = (dateStr) => { const d = new Date((dateStr || today()) + 'T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + 1); return d.toISOString().slice(0, 10); };
const cents = (dollars) => Math.round(Number(dollars) * 100);
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(err => { console.error(err); fail(res, 400, err.message || 'Something went wrong'); });

const hits = new Map(); // simple in-memory rate limiter
function rateLimit(key, max, windowMs) {
  const now = Date.now();
  const arr = (hits.get(key) || []).filter(t => now - t < windowMs);
  arr.push(now); hits.set(key, arr);
  return arr.length <= max;
}
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (!v.some(t => now - t < 3600e3)) hits.delete(k); }, 600e3).unref();

const IMAGE_TYPES = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif', 'image/heic': '.heic', 'image/heif': '.heif' };
function makeUpload() {
  const s = getSettings();
  return multer({
    storage: multer.diskStorage({
      destination: UPLOAD_DIR,
      filename: (req, file, cb) => cb(null, crypto.randomBytes(16).toString('hex') + (IMAGE_TYPES[file.mimetype] || '')),
    }),
    limits: { fileSize: (Number(s.max_photo_mb) || 8) * 1024 * 1024, files: Number(s.max_photos) || 8, fields: 40 },
    fileFilter: (req, file, cb) => IMAGE_TYPES[file.mimetype] ? cb(null, true) : cb(new Error('Only image files (JPG, PNG, WEBP, GIF, HEIC) are allowed.')),
  }).array('photos');
}
const uploadMw = (req, res, next) => makeUpload()(req, res, err => {
  if (err) return fail(res, 400, err.code === 'LIMIT_FILE_SIZE' ? `Each photo must be under ${getSettings().max_photo_mb} MB.` : err.code === 'LIMIT_FILE_COUNT' ? `You can upload up to ${getSettings().max_photos} photos.` : err.message);
  next();
});
const removeFiles = (files) => (files || []).forEach(f => fs.unlink(f.path, () => {}));

function publicBase(req) {
  const s = getSettings();
  return (s.public_url || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
}

function effectiveStatus(sub) {
  if (!sub) return 'not_setup';
  if (sub.processor === 'manual' && sub.status === 'active' && sub.next_due_date) {
    const grace = Number(getSettings().payment_grace_days) || 0;
    const due = new Date(sub.next_due_date + 'T00:00:00Z'); due.setUTCDate(due.getUTCDate() + grace);
    if (due < new Date()) return 'past_due';
  }
  return sub.status;
}

function leadDetail(id) {
  const lead = db.prepare('SELECT * FROM leads WHERE id = ?').get(id);
  if (!lead) return null;
  lead.services_wanted = JSON.parse(lead.services_wanted || '[]');
  lead.photos = db.prepare('SELECT id, original_name, mime, size FROM photos WHERE lead_id = ? AND campaign_id IS NULL ORDER BY id').all(id);
  const sub = db.prepare('SELECT * FROM subscriptions WHERE lead_id = ?').get(id);
  lead.subscription = sub ? { ...sub, effective_status: effectiveStatus(sub) } : null;
  lead.payments = db.prepare('SELECT * FROM payments WHERE lead_id = ? ORDER BY paid_at DESC').all(id);
  lead.total_paid_cents = lead.payments.reduce((a, p) => a + p.amount_cents, 0);
  lead.activity = db.prepare('SELECT * FROM activity WHERE lead_id = ? ORDER BY id DESC LIMIT 50').all(id);
  lead.campaigns = db.prepare('SELECT id, status, created_at FROM campaigns WHERE lead_id = ? ORDER BY id DESC').all(id);
  return lead;
}

function clientRows() {
  const rows = db.prepare(`
    SELECT l.id, l.business_name, l.contact_name, l.email, l.phone, l.accepted_at, l.created_at,
      s.monthly_amount_cents, s.currency, s.processor, s.status AS sub_status, s.next_due_date, s.checkout_url, s.cancelled_at,
      s.stripe_subscription_id, s.processor,
      (SELECT COALESCE(SUM(amount_cents),0) FROM payments p WHERE p.lead_id = l.id) AS total_paid_cents,
      (SELECT MAX(paid_at) FROM payments p WHERE p.lead_id = l.id) AS last_paid_at
    FROM leads l LEFT JOIN subscriptions s ON s.lead_id = l.id
    WHERE l.status = 'accepted' ORDER BY l.business_name COLLATE NOCASE`).all();
  return rows.map(r => ({ ...r, effective_status: effectiveStatus(r.sub_status ? { status: r.sub_status, processor: r.processor, next_due_date: r.next_due_date } : null) }));
}

// ---------- Stripe webhook (must use raw body, registered before express.json) ----------
app.post('/api/stripe/webhook', express.raw({ type: 'application/json', limit: '1mb' }), wrap(async (req, res) => {
  const s = getSettings();
  const raw = req.body.toString('utf8');
  if (!verifyWebhook(raw, req.get('stripe-signature'), s.stripe_webhook_secret)) return fail(res, 400, 'Invalid signature');
  const event = JSON.parse(raw);
  const obj = event.data?.object || {};
  const customer = obj.customer || (obj.object === 'customer' ? obj.id : null);
  if (customer) await syncStripeCustomer(s, customer).catch(e => console.error('[stripe sync]', e.message));
  res.json({ received: true });
}));

app.use(express.json({ limit: '1mb' }));

// ---------- Static + pages ----------
app.use(express.static(path.join(__dirname, 'public'), { index: 'index.html', extensions: ['html'] }));
app.get('/login', (req, res) => auth.isAuthed(req) ? res.redirect('/dashboard') : res.sendFile(path.join(__dirname, 'views', 'login.html')));
app.get('/dashboard', auth.requireOwnerPage, (req, res) => res.sendFile(path.join(__dirname, 'views', 'dashboard.html')));

// ---------- Public API ----------
app.get('/api/public/config', (req, res) => {
  const s = getSettings();
  res.json({
    site_name: s.site_name, tagline: s.tagline, accent_color: s.accent_color,
    accepting_submissions: s.accepting_submissions, closed_message: s.closed_message,
    require_photos: s.require_photos, max_photos: s.max_photos, max_photo_mb: s.max_photo_mb,
    service_options: s.service_options, thank_you_message: s.thank_you_message,
    require_consent: s.require_consent, consent_text: s.consent_text,
    public_contact_email: s.public_contact_email, public_phone: s.public_phone,
  });
});

app.post('/api/public/submit', uploadMw, wrap(async (req, res) => {
  const s = getSettings();
  const b = req.body || {};
  const files = req.files || [];
  const bad = (msg) => { removeFiles(files); return fail(res, 400, msg); };
  if (!s.accepting_submissions) return bad(s.closed_message);
  if (b.website) { removeFiles(files); return ok(res); } // honeypot: silently drop bots
  if (!rateLimit('submit:' + req.ip, Number(s.submissions_per_hour_per_ip) || 5, 3600e3)) return bad('Too many submissions. Please try again later.');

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
  if (!lead.business_name) return bad('Please enter your business name.');
  if (!lead.description) return bad('Please describe your business.');
  if (!lead.offering_type) return bad('Please tell us whether you offer services, goods, or both.');
  if (!lead.services_wanted.length && !lead.services_other) return bad('Please choose at least one service you want from us.');
  if (!lead.contact_name) return bad('Please enter your name.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(lead.email)) return bad('Please enter a valid email address.');
  if (lead.phone && !/^[0-9+()\-.\s]{7,20}$/.test(lead.phone)) return bad('Please enter a valid phone number (or leave it blank).');
  if (s.require_photos && !files.length) return bad('Please add at least one photo of your business.');
  if (s.require_consent && b.consent !== 'yes') return bad('Please agree to be contacted.');
  if (!lead.contact_business_name) lead.contact_business_name = lead.business_name;

  const r = db.prepare(`INSERT INTO leads (business_name, description, address, is_new_business, offering_type, offering_details,
    services_wanted, services_other, contact_name, contact_business_name, email, phone, ip)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(lead.business_name, lead.description, lead.address, lead.is_new_business,
    lead.offering_type, lead.offering_details, JSON.stringify(lead.services_wanted), lead.services_other, lead.contact_name,
    lead.contact_business_name, lead.email, lead.phone, req.ip);
  const id = Number(r.lastInsertRowid);
  const ins = db.prepare('INSERT INTO photos (lead_id, filename, original_name, mime, size) VALUES (?,?,?,?,?)');
  for (const f of files) ins.run(id, f.filename, clean(f.originalname, 200), f.mimetype, f.size);
  logActivity(id, 'lead', `New lead submitted: ${lead.business_name}`);

  if (s.notify_new_lead && s.notify_email) mail.trySend(s, {
    to: s.notify_email, subject: `New lead: ${lead.business_name}`,
    text: `${lead.contact_name} (${lead.email}${lead.phone ? ', ' + lead.phone : ''}) submitted ${lead.business_name}.\nServices wanted: ${lead.services_wanted.join(', ')} ${lead.services_other}\n\nOpen your dashboard: ${publicBase(req)}/dashboard`,
  });
  if (s.send_confirmation_to_submitter) mail.trySend(s, {
    to: lead.email, subject: `We received your info — ${s.site_name}`,
    text: `Hi ${lead.contact_name},\n\n${s.thank_you_message}\n\n— ${s.site_name}`,
  });
  ok(res, { message: s.thank_you_message });
}));

// ---------- Auth API ----------
app.post('/api/login', wrap(async (req, res) => {
  if (!rateLimit('login:' + req.ip, 8, 15 * 60e3)) return fail(res, 429, 'Too many login attempts. Wait 15 minutes and try again.');
  const owner = auth.getOwner();
  if (!owner) return fail(res, 400, 'No owner account exists yet. Run "npm run set-owner" on the server first.');
  const { email, password } = req.body || {};
  const good = String(email || '').trim().toLowerCase() === owner.email && auth.verifyPassword(String(password || ''), owner.pass_hash);
  if (!good) return fail(res, 401, 'Wrong email or password.');
  auth.createSession(req, res);
  ok(res);
}));
app.post('/api/logout', (req, res) => { auth.destroySession(req, res); ok(res); });

// ---------- Owner API ----------
const owner = express.Router();
owner.use(auth.requireOwner);

owner.get('/overview', (req, res) => {
  const count = (status) => db.prepare('SELECT COUNT(*) c FROM leads WHERE status = ?').get(status).c;
  const clients = clientRows();
  const billing = clients.filter(c => ['active', 'past_due'].includes(c.effective_status));
  const month = new Date().toISOString().slice(0, 7);
  res.json({
    counts: { new: count('new'), reviewing: count('reviewing'), accepted: count('accepted'), declined: count('declined') },
    mrr_cents: billing.reduce((a, c) => a + (c.monthly_amount_cents || 0), 0),
    total_collected_cents: db.prepare('SELECT COALESCE(SUM(amount_cents),0) t FROM payments').get().t,
    collected_this_month_cents: db.prepare("SELECT COALESCE(SUM(amount_cents),0) t FROM payments WHERE substr(paid_at,1,7) = ?").get(month).t,
    past_due: clients.filter(c => c.effective_status === 'past_due').map(c => ({ id: c.id, business_name: c.business_name, monthly_amount_cents: c.monthly_amount_cents })),
    not_setup: clients.filter(c => !c.sub_status || c.sub_status === 'not_setup').map(c => ({ id: c.id, business_name: c.business_name })),
    active_clients: billing.length,
    campaigns: db.prepare("SELECT SUM(status='active') active, COUNT(*) total FROM campaigns").get(),
    recent_leads: db.prepare("SELECT id, business_name, contact_name, status, created_at FROM leads ORDER BY id DESC LIMIT 6").all(),
    recent_payments: db.prepare('SELECT p.*, l.business_name FROM payments p JOIN leads l ON l.id = p.lead_id ORDER BY p.paid_at DESC LIMIT 6').all(),
    activity: db.prepare('SELECT a.*, l.business_name FROM activity a LEFT JOIN leads l ON l.id = a.lead_id ORDER BY a.id DESC LIMIT 12').all(),
    currency: getSettings().currency,
  });
});

owner.get('/leads', (req, res) => {
  const statuses = String(req.query.status || 'new,reviewing').split(',').filter(x => ['new', 'reviewing', 'declined', 'accepted'].includes(x));
  const q = `%${clean(req.query.q, 100)}%`;
  const rows = db.prepare(`SELECT l.id, l.business_name, l.contact_name, l.email, l.status, l.created_at, l.services_wanted,
      (SELECT COUNT(*) FROM photos p WHERE p.lead_id = l.id AND p.campaign_id IS NULL) AS photo_count
    FROM leads l WHERE l.status IN (${statuses.map(() => '?').join(',') || "''"})
    AND (l.business_name LIKE ? OR l.contact_name LIKE ? OR l.email LIKE ?) ORDER BY l.id DESC`).all(...statuses, q, q, q);
  res.json(rows.map(r => ({ ...r, services_wanted: JSON.parse(r.services_wanted || '[]') })));
});

owner.get('/leads/:id', (req, res) => {
  const l = leadDetail(Number(req.params.id));
  l ? res.json(l) : fail(res, 404, 'Not found');
});

owner.post('/leads/:id/status', (req, res) => {
  const id = Number(req.params.id);
  const status = req.body?.status;
  if (!['new', 'reviewing', 'accepted', 'declined'].includes(status)) return fail(res, 400, 'Invalid status');
  const lead = db.prepare('SELECT * FROM leads WHERE id = ?').get(id);
  if (!lead) return fail(res, 404, 'Not found');
  db.prepare(`UPDATE leads SET status = ?, updated_at = datetime('now'), accepted_at = CASE WHEN ? = 'accepted' THEN COALESCE(accepted_at, datetime('now')) ELSE accepted_at END WHERE id = ?`).run(status, status, id);
  if (status === 'accepted') {
    const s = getSettings();
    db.prepare(`INSERT INTO subscriptions (lead_id, monthly_amount_cents, currency, processor, status) VALUES (?, ?, ?, ?, 'not_setup') ON CONFLICT(lead_id) DO NOTHING`)
      .run(id, cents(s.default_monthly_price || 0), s.currency || 'usd', s.payment_processor || 'manual');
  }
  const label = { accepted: 'Accepted as a client', reviewing: 'Marked as reviewing', declined: 'Declined', new: 'Moved back to new' }[status];
  logActivity(id, 'status', `${label}: ${lead.business_name}`);
  ok(res, { lead: leadDetail(id) });
});

owner.patch('/leads/:id', (req, res) => {
  const id = Number(req.params.id);
  const allowed = ['business_name', 'description', 'address', 'is_new_business', 'offering_type', 'offering_details', 'services_other', 'contact_name', 'contact_business_name', 'email', 'phone', 'notes'];
  const b = req.body || {};
  for (const k of allowed) if (k in b) db.prepare(`UPDATE leads SET ${k} = ?, updated_at = datetime('now') WHERE id = ?`).run(clean(b[k], 5000), id);
  ok(res, { lead: leadDetail(id) });
});

owner.delete('/leads/:id', (req, res) => {
  const id = Number(req.params.id);
  const photos = db.prepare('SELECT filename FROM photos WHERE lead_id = ? AND campaign_id IS NULL').all(id);
  db.prepare('DELETE FROM leads WHERE id = ?').run(id);
  for (const p of photos) {
    const stillUsed = db.prepare('SELECT 1 FROM photos WHERE filename = ?').get(p.filename);
    if (!stillUsed) fs.unlink(path.join(UPLOAD_DIR, p.filename), () => {});
  }
  ok(res);
});

owner.get('/photos/:id', (req, res) => {
  const p = db.prepare('SELECT * FROM photos WHERE id = ?').get(Number(req.params.id));
  if (!p) return res.status(404).end();
  res.setHeader('Content-Type', p.mime || 'application/octet-stream');
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.sendFile(path.join(UPLOAD_DIR, p.filename));
});

owner.get('/clients', (req, res) => res.json(clientRows()));

// ---- Payments ----
owner.get('/payments', (req, res) => {
  const s = getSettings();
  res.json({
    clients: clientRows(),
    payments: db.prepare('SELECT p.*, l.business_name FROM payments p JOIN leads l ON l.id = p.lead_id ORDER BY p.paid_at DESC LIMIT 200').all(),
    processor: s.payment_processor, stripe_connected: !!s.stripe_secret_key, webhook_set: !!s.stripe_webhook_secret,
    currency: s.currency, webhook_url: `${publicBase(req)}/api/stripe/webhook`,
  });
});

owner.post('/clients/:id/subscription', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const s = getSettings();
  const lead = db.prepare("SELECT * FROM leads WHERE id = ? AND status = 'accepted'").get(id);
  if (!lead) return fail(res, 404, 'Client not found (accept the lead first).');
  const amount = cents(req.body?.amount);
  const processor = req.body?.processor === 'stripe' ? 'stripe' : 'manual';
  if (!(amount > 0)) return fail(res, 400, 'Enter a monthly amount greater than 0.');
  const existing = db.prepare('SELECT * FROM subscriptions WHERE lead_id = ?').get(id);
  if (existing && ['active', 'past_due', 'pending'].includes(existing.status) && existing.processor === 'stripe' && existing.stripe_subscription_id)
    return fail(res, 400, 'This client already has a live Stripe subscription. Cancel it first to change the price.');

  let fields = { monthly_amount_cents: amount, currency: s.currency || 'usd', processor, cancelled_at: null };
  if (processor === 'manual') {
    const start = clean(req.body?.start_date, 10) || today();
    Object.assign(fields, { status: 'active', next_due_date: start, started_at: start, checkout_url: null, stripe_subscription_id: null });
  } else {
    let customerId = existing?.stripe_customer_id;
    if (!customerId) {
      const c = await stripe(s.stripe_secret_key, 'POST', '/customers', { email: lead.email, name: lead.business_name, metadata: { lead_id: id, contact_name: lead.contact_name } });
      customerId = c.id;
    }
    const base = publicBase(req);
    const session = await stripe(s.stripe_secret_key, 'POST', '/checkout/sessions', {
      mode: 'subscription', customer: customerId,
      success_url: `${base}/thanks?paid=1`, cancel_url: `${base}/thanks?paid=0`,
      line_items: { 0: { quantity: 1, price_data: { currency: s.currency || 'usd', unit_amount: amount, recurring: { interval: 'month' }, product_data: { name: `${s.site_name} — ${lead.business_name} monthly plan` } } } },
      metadata: { lead_id: id }, subscription_data: { metadata: { lead_id: id } },
    });
    Object.assign(fields, { status: 'pending', stripe_customer_id: customerId, stripe_subscription_id: null, checkout_url: session.url, next_due_date: null });
  }
  const cols = Object.keys(fields);
  if (existing) db.prepare(`UPDATE subscriptions SET ${cols.map(c => `${c} = ?`).join(', ')}, updated_at = datetime('now') WHERE lead_id = ?`).run(...cols.map(c => fields[c]), id);
  else db.prepare(`INSERT INTO subscriptions (lead_id, ${cols.join(', ')}) VALUES (?, ${cols.map(() => '?').join(', ')})`).run(id, ...cols.map(c => fields[c]));
  logActivity(id, 'subscription', `Subscription set up (${processor}, ${(amount / 100).toFixed(2)}/mo): ${lead.business_name}`);
  ok(res, { lead: leadDetail(id) });
}));

owner.post('/clients/:id/email-payment-link', wrap(async (req, res) => {
  const id = Number(req.params.id); const s = getSettings();
  const lead = db.prepare('SELECT * FROM leads WHERE id = ?').get(id);
  const sub = db.prepare('SELECT * FROM subscriptions WHERE lead_id = ?').get(id);
  if (!lead || !sub?.checkout_url) return fail(res, 400, 'No payment link exists for this client yet.');
  await mail.sendMail(s, { to: lead.email, subject: `Your ${s.site_name} subscription`,
    text: `Hi ${lead.contact_name},\n\nWelcome aboard! Please start your monthly plan for ${lead.business_name} (${(sub.monthly_amount_cents / 100).toFixed(2)} ${sub.currency.toUpperCase()}/month) here:\n\n${sub.checkout_url}\n\nThank you,\n${s.site_name}` });
  logActivity(id, 'subscription', `Payment link emailed to ${lead.email}`);
  ok(res);
}));

owner.post('/clients/:id/payments', (req, res) => {
  const id = Number(req.params.id);
  const lead = db.prepare('SELECT * FROM leads WHERE id = ?').get(id);
  if (!lead) return fail(res, 404, 'Not found');
  const amount = cents(req.body?.amount);
  if (!(amount > 0)) return fail(res, 400, 'Enter an amount greater than 0.');
  const paidAt = /^\d{4}-\d{2}-\d{2}$/.test(req.body?.paid_at || '') ? req.body.paid_at + ' 12:00:00' : new Date().toISOString().replace('T', ' ').slice(0, 19);
  db.prepare('INSERT INTO payments (lead_id, amount_cents, currency, method, reference, note, paid_at) VALUES (?,?,?,?,?,?,?)')
    .run(id, amount, getSettings().currency, clean(req.body?.method, 50) || 'manual', clean(req.body?.reference, 200), clean(req.body?.note, 500), paidAt);
  const sub = db.prepare('SELECT * FROM subscriptions WHERE lead_id = ?').get(id);
  if (sub && sub.processor === 'manual' && sub.status === 'active') {
    db.prepare("UPDATE subscriptions SET next_due_date = ?, updated_at = datetime('now') WHERE lead_id = ?").run(addMonth(sub.next_due_date || today()), id);
  }
  logActivity(id, 'payment', `Payment recorded: ${(amount / 100).toFixed(2)} from ${lead.business_name}`);
  ok(res, { lead: leadDetail(id) });
});

owner.delete('/payments/:id', (req, res) => { db.prepare('DELETE FROM payments WHERE id = ?').run(Number(req.params.id)); ok(res); });

owner.post('/clients/:id/cancel', wrap(async (req, res) => {
  const id = Number(req.params.id); const s = getSettings();
  const lead = db.prepare('SELECT * FROM leads WHERE id = ?').get(id);
  const sub = db.prepare('SELECT * FROM subscriptions WHERE lead_id = ?').get(id);
  if (!lead || !sub) return fail(res, 404, 'No subscription found for this client.');
  if (sub.processor === 'stripe' && sub.stripe_subscription_id) {
    await stripe(s.stripe_secret_key, 'DELETE', `/subscriptions/${sub.stripe_subscription_id}`);
  }
  db.prepare("UPDATE subscriptions SET status = 'cancelled', cancelled_at = datetime('now'), checkout_url = NULL, updated_at = datetime('now') WHERE lead_id = ?").run(id);
  logActivity(id, 'subscription', `Subscription cancelled: ${lead.business_name}`);
  ok(res, { lead: leadDetail(id) });
}));

async function syncStripeCustomer(s, customerId) {
  const sub = db.prepare('SELECT * FROM subscriptions WHERE stripe_customer_id = ?').get(customerId);
  if (!sub) return;
  const list = await stripe(s.stripe_secret_key, 'GET', '/subscriptions', { customer: customerId, status: 'all', limit: 5 });
  const latest = (list.data || []).sort((a, b) => b.created - a.created)[0];
  if (latest) {
    const end = latest.items?.data?.[0]?.current_period_end || latest.current_period_end;
    const status = STATUS_MAP[latest.status] || sub.status;
    db.prepare(`UPDATE subscriptions SET stripe_subscription_id = ?, status = ?, next_due_date = ?,
      started_at = COALESCE(started_at, ?), cancelled_at = CASE WHEN ? = 'cancelled' THEN COALESCE(cancelled_at, datetime('now')) ELSE NULL END,
      checkout_url = CASE WHEN ? IN ('active','past_due') THEN NULL ELSE checkout_url END, updated_at = datetime('now') WHERE id = ?`)
      .run(latest.id, status, end ? new Date(end * 1000).toISOString().slice(0, 10) : null,
        new Date(latest.created * 1000).toISOString().slice(0, 10), status, status, sub.id);
  }
  const invoices = await stripe(s.stripe_secret_key, 'GET', '/invoices', { customer: customerId, status: 'paid', limit: 100 });
  const ins = db.prepare(`INSERT INTO payments (lead_id, amount_cents, currency, method, reference, stripe_invoice_id, paid_at)
    VALUES (?,?,?,?,?,?,?) ON CONFLICT(stripe_invoice_id) DO NOTHING`);
  for (const inv of invoices.data || []) {
    if (!inv.amount_paid) continue;
    const paidTs = inv.status_transitions?.paid_at || inv.created;
    const r = ins.run(sub.lead_id, inv.amount_paid, inv.currency, 'stripe', inv.number || inv.id, inv.id, new Date(paidTs * 1000).toISOString().replace('T', ' ').slice(0, 19));
    if (r.changes) logActivity(sub.lead_id, 'payment', `Stripe payment received: ${(inv.amount_paid / 100).toFixed(2)}`);
  }
}

owner.post('/payments/sync', wrap(async (req, res) => {
  const s = getSettings();
  if (!s.stripe_secret_key) return fail(res, 400, 'Stripe is not connected.');
  const subs = db.prepare("SELECT stripe_customer_id FROM subscriptions WHERE processor = 'stripe' AND stripe_customer_id IS NOT NULL").all();
  for (const sub of subs) await syncStripeCustomer(s, sub.stripe_customer_id);
  ok(res, { synced: subs.length });
}));

owner.post('/payments/processor', wrap(async (req, res) => {
  const b = req.body || {};
  if (b.processor) setSetting('payment_processor', b.processor === 'stripe' ? 'stripe' : 'manual');
  if (b.stripe_secret_key) {
    const key = clean(b.stripe_secret_key, 300);
    if (!/^(sk|rk)_(test|live)_/.test(key)) return fail(res, 400, 'That does not look like a Stripe secret key (it should start with sk_test_ or sk_live_).');
    const acct = await stripe(key, 'GET', '/balance'); // validates the key; free, read-only
    if (!acct) return fail(res, 400, 'Could not verify key');
    setSetting('stripe_secret_key', key);
  }
  if (b.stripe_webhook_secret) setSetting('stripe_webhook_secret', clean(b.stripe_webhook_secret, 300));
  if (b.disconnect) { setSetting('stripe_secret_key', ''); setSetting('stripe_webhook_secret', ''); setSetting('payment_processor', 'manual'); }
  ok(res);
}));

// ---- Campaigns ----
function campaignRow(c) {
  return { ...c, result: c.result_json ? JSON.parse(c.result_json) : null, result_json: undefined,
    photos: db.prepare('SELECT id, original_name FROM photos WHERE campaign_id = ? ORDER BY id').all(c.id) };
}
async function runGeneration(id) {
  const c = db.prepare('SELECT * FROM campaigns WHERE id = ?').get(id);
  const photos = db.prepare('SELECT * FROM photos WHERE campaign_id = ?').all(id);
  let offering = '', address = '';
  if (c.lead_id) {
    const l = db.prepare('SELECT * FROM leads WHERE id = ?').get(c.lead_id);
    if (l) { offering = [l.offering_type, l.offering_details].filter(Boolean).join(': '); address = l.address || ''; }
  }
  try {
    const out = await grok.generateCampaign(getSettings(), { ...c, offering, address }, photos);
    db.prepare("UPDATE campaigns SET result_json = ?, raw_text = ?, error = NULL, updated_at = datetime('now') WHERE id = ?").run(JSON.stringify(out.json), out.raw, id);
  } catch (e) {
    db.prepare("UPDATE campaigns SET error = ?, updated_at = datetime('now') WHERE id = ?").run(e.message, id);
  }
  return campaignRow(db.prepare('SELECT * FROM campaigns WHERE id = ?').get(id));
}

owner.get('/campaigns', (req, res) => res.json(db.prepare('SELECT * FROM campaigns ORDER BY id DESC').all().map(campaignRow)));

owner.post('/campaigns', uploadMw, wrap(async (req, res) => {
  const b = req.body || {};
  const leadId = b.lead_id ? Number(b.lead_id) : null;
  const name = clean(b.business_name, 200);
  if (!name) { removeFiles(req.files); return fail(res, 400, 'Business name is required.'); }
  const r = db.prepare('INSERT INTO campaigns (lead_id, business_name, description, goal, location, budget) VALUES (?,?,?,?,?,?)')
    .run(leadId, name, clean(b.description, 5000), clean(b.goal, 300), clean(b.location, 300), clean(b.budget, 200));
  const id = Number(r.lastInsertRowid);
  const ins = db.prepare('INSERT INTO photos (lead_id, campaign_id, filename, original_name, mime, size) VALUES (?,?,?,?,?,?)');
  if (leadId && b.use_lead_photos === 'yes') {
    for (const p of db.prepare('SELECT * FROM photos WHERE lead_id = ? AND campaign_id IS NULL').all(leadId)) ins.run(null, id, p.filename, p.original_name, p.mime, p.size);
  }
  for (const f of req.files || []) ins.run(null, id, f.filename, clean(f.originalname, 200), f.mimetype, f.size);
  if (leadId) logActivity(leadId, 'campaign', `Campaign created for ${name}`);
  res.json(await runGeneration(id));
}));

owner.post('/campaigns/:id/regenerate', wrap(async (req, res) => res.json(await runGeneration(Number(req.params.id)))));

owner.patch('/campaigns/:id', (req, res) => {
  const id = Number(req.params.id); const b = req.body || {};
  if (b.status) db.prepare("UPDATE campaigns SET status = ?, updated_at = datetime('now') WHERE id = ?").run(b.status === 'active' ? 'active' : 'inactive', id);
  for (const k of ['business_name', 'description', 'goal', 'location', 'budget']) if (k in b) db.prepare(`UPDATE campaigns SET ${k} = ?, updated_at = datetime('now') WHERE id = ?`).run(clean(b[k], 5000), id);
  ok(res);
});

owner.delete('/campaigns/:id', (req, res) => {
  const id = Number(req.params.id);
  const photos = db.prepare('SELECT filename FROM photos WHERE campaign_id = ?').all(id);
  db.prepare('DELETE FROM campaigns WHERE id = ?').run(id);
  for (const p of photos) if (!db.prepare('SELECT 1 FROM photos WHERE filename = ?').get(p.filename)) fs.unlink(path.join(UPLOAD_DIR, p.filename), () => {});
  ok(res);
});

// ---- Settings ----
owner.get('/settings', (req, res) => {
  const s = getSettings();
  const out = { ...s };
  for (const k of SECRET_KEYS) out[k] = s[k] ? `••••${String(s[k]).slice(-4)}` : '';
  out.owner_email = auth.getOwner()?.email;
  out.smtp_configured = mail.configured(s);
  res.json(out);
});

owner.put('/settings', (req, res) => {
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
    if (k === 'max_photo_mb') v = Math.min(Math.max(1, v), 25);
    if (k === 'session_hours') v = Math.min(Math.max(1, v), 720);
    setSetting(k, v);
  }
  if (b.clear_secret && SECRET_KEYS.includes(b.clear_secret)) setSetting(b.clear_secret, '');
  ok(res);
});

owner.post('/settings/account', (req, res) => {
  const o = auth.getOwner(); const b = req.body || {};
  if (!auth.verifyPassword(String(b.current_password || ''), o.pass_hash)) return fail(res, 401, 'Current password is incorrect.');
  const email = clean(b.email, 200) || o.email;
  const pw = b.new_password ? String(b.new_password) : null;
  if (pw && pw.length < 10) return fail(res, 400, 'New password must be at least 10 characters.');
  if (pw) auth.setOwner(email, pw);
  else db.prepare('UPDATE owner SET email = ? WHERE id = 1').run(email.toLowerCase());
  if (pw) auth.createSession(req, res); // keep this device logged in
  ok(res);
});

owner.post('/settings/logout-all', (req, res) => { db.prepare('DELETE FROM sessions').run(); auth.destroySession(req, res); ok(res); });

owner.post('/settings/test-email', wrap(async (req, res) => {
  const s = getSettings();
  await mail.sendMail(s, { to: s.notify_email || s.smtp_user, subject: `${s.site_name} test email`, text: 'Your email settings work!' });
  ok(res);
}));

owner.post('/settings/test-grok', wrap(async (req, res) => ok(res, { models: await grok.testKey(getSettings()) })));

owner.get('/export/leads.csv', (req, res) => {
  const rows = db.prepare('SELECT * FROM leads ORDER BY id').all();
  const cols = ['id', 'status', 'business_name', 'description', 'address', 'is_new_business', 'offering_type', 'offering_details', 'services_wanted', 'services_other', 'contact_name', 'contact_business_name', 'email', 'phone', 'notes', 'created_at', 'accepted_at'];
  const esc = (v) => { let s = String(v ?? ''); if (/^[=+\-@]/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="leads-${today()}.csv"`);
  res.send([cols.join(','), ...rows.map(r => cols.map(c => esc(r[c])).join(','))].join('\n'));
});

owner.get('/export/backup.json', (req, res) => {
  res.setHeader('Content-Disposition', `attachment; filename="advertising-engines-backup-${today()}.json"`);
  res.json({
    exported_at: new Date().toISOString(),
    leads: db.prepare('SELECT * FROM leads').all(), subscriptions: db.prepare('SELECT * FROM subscriptions').all(),
    payments: db.prepare('SELECT * FROM payments').all(), campaigns: db.prepare('SELECT * FROM campaigns').all(),
  });
});

app.use('/api/owner', owner);
app.use('/api', (req, res) => fail(res, 404, 'Not found'));
app.use((req, res) => res.status(404).sendFile(path.join(__dirname, 'public', 'index.html')));

app.listen(PORT, () => {
  console.log(`Advertising Engines running at http://localhost:${PORT}`);
  console.log(`Owner login: http://localhost:${PORT}/login`);
  if (!auth.getOwner()) console.log('⚠  No owner account yet. Run: npm run set-owner -- you@example.com "a-strong-password"');
});
