'use strict';
const crypto = require('crypto');
const { db, getSettings } = require('./db');

const SCRYPT = { N: 16384, r: 8, p: 1 };
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  return `scrypt$${salt.toString('hex')}$${crypto.scryptSync(password, salt, 64, SCRYPT).toString('hex')}`;
}
function verifyPassword(password, stored) {
  const [alg, saltHex, hashHex] = String(stored || '').split('$');
  if (alg !== 'scrypt') return false;
  const hash = crypto.scryptSync(String(password), Buffer.from(saltHex, 'hex'), 64, SCRYPT);
  const expected = Buffer.from(hashHex, 'hex');
  return expected.length === hash.length && crypto.timingSafeEqual(expected, hash);
}
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

// ---- Owner ----
async function setOwner(email, password) {
  if (!email || !password || password.length < 10) throw new Error('Email and a password of at least 10 characters are required.');
  await db.run(`INSERT INTO owner (id, email, pass_hash) VALUES (1, ?, ?)
    ON CONFLICT(id) DO UPDATE SET email = excluded.email, pass_hash = excluded.pass_hash`, email.trim().toLowerCase(), hashPassword(password));
  await db.run("DELETE FROM sessions WHERE role = 'owner'");
}
const getOwner = () => db.get('SELECT * FROM owner WHERE id = 1');

// ---- Sessions (separate cookies for owner and clients) ----
const COOKIES = { owner: 'ae_session', client: 'ae_client' };
function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function cookie(req, name, value, maxAge) {
  return `${name}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${req.secure ? '; Secure' : ''}`;
}
async function createSession(req, res, role, leadId = null) {
  const token = crypto.randomBytes(32).toString('hex');
  const hours = Number(getSettings().session_hours) || 12;
  await db.run('INSERT INTO sessions (token, role, lead_id, expires_at, ip, ua) VALUES (?, ?, ?, ?, ?, ?)',
    sha256(token), role, leadId, Date.now() + hours * 3600e3, req.ip, String(req.headers['user-agent'] || '').slice(0, 200));
  res.append('Set-Cookie', cookie(req, COOKIES[role], token, hours * 3600));
}
async function destroySession(req, res, role) {
  const token = parseCookies(req)[COOKIES[role]];
  if (token) await db.run('DELETE FROM sessions WHERE token = ?', sha256(token));
  res.append('Set-Cookie', cookie(req, COOKIES[role], '', 0));
}
async function getSession(req, role) {
  const token = parseCookies(req)[COOKIES[role]];
  if (!token) return null;
  const s = await db.get('SELECT * FROM sessions WHERE token = ? AND role = ?', sha256(token), role);
  if (!s) return null;
  if (s.expires_at < Date.now()) { await db.run('DELETE FROM sessions WHERE token = ?', s.token); return null; }
  return s;
}

// Client sessions are only valid while the business is an accepted client and the account is enabled.
async function clientFromSession(req) {
  const s = await getSession(req, 'client');
  if (!s) return null;
  const a = await db.get(`SELECT a.lead_id, a.email FROM client_accounts a JOIN leads l ON l.id = a.lead_id
    WHERE a.lead_id = ? AND a.disabled = 0 AND l.status = 'accepted'`, s.lead_id);
  return a && getSettings().portal_enabled ? a : null;
}

const wrapGuard = (fn) => (req, res, next) => fn(req, res, next).catch(next);
// API guards. State-changing requests must carry the X-AE header (CSRF protection).
const requireOwner = wrapGuard(async (req, res, next) => {
  if (!await getSession(req, 'owner')) return res.status(401).json({ error: 'Not logged in' });
  if (req.method !== 'GET' && req.get('X-AE') !== '1') return res.status(403).json({ error: 'Bad request origin' });
  next();
});
const requireOwnerPage = wrapGuard(async (req, res, next) => (await getSession(req, 'owner')) ? next() : res.redirect('/login'));
const requireClient = wrapGuard(async (req, res, next) => {
  const c = await clientFromSession(req);
  if (!c) return res.status(401).json({ error: 'Not logged in' });
  if (req.method !== 'GET' && req.get('X-AE') !== '1') return res.status(403).json({ error: 'Bad request origin' });
  req.client = c; next();
});
const requireClientPage = wrapGuard(async (req, res, next) => (await clientFromSession(req)) ? next() : res.redirect('/portal/login'));

module.exports = { hashPassword, verifyPassword, sha256, setOwner, getOwner, createSession, destroySession, getSession, clientFromSession,
  requireOwner, requireOwnerPage, requireClient, requireClientPage };
