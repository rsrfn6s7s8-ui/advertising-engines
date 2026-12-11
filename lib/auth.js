'use strict';
const crypto = require('crypto');
const { db, getSettings } = require('./db');

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}
function verifyPassword(password, stored) {
  const [alg, saltHex, hashHex] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const hash = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), 64, { N: 16384, r: 8, p: 1 });
  const expected = Buffer.from(hashHex, 'hex');
  return expected.length === hash.length && crypto.timingSafeEqual(expected, hash);
}

function setOwner(email, password) {
  if (!email || !password || password.length < 10) throw new Error('Email and a password of at least 10 characters are required.');
  db.prepare(`INSERT INTO owner (id, email, pass_hash) VALUES (1, ?, ?)
    ON CONFLICT(id) DO UPDATE SET email = excluded.email, pass_hash = excluded.pass_hash`)
    .run(email.trim().toLowerCase(), hashPassword(password));
  db.prepare('DELETE FROM sessions').run(); // log out everywhere
}
function getOwner() { return db.prepare('SELECT * FROM owner WHERE id = 1').get(); }

const COOKIE = 'ae_session';
function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function createSession(req, res) {
  const token = crypto.randomBytes(32).toString('hex');
  const hours = Number(getSettings().session_hours) || 12;
  const expires = Date.now() + hours * 3600 * 1000;
  db.prepare('INSERT INTO sessions (token, expires_at, ip, ua) VALUES (?, ?, ?, ?)')
    .run(token, expires, req.ip, String(req.headers['user-agent'] || '').slice(0, 200));
  const secure = req.secure ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${hours * 3600}${secure}`);
}
function destroySession(req, res) {
  const token = parseCookies(req)[COOKIE];
  if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  res.setHeader('Set-Cookie', `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
}
function isAuthed(req) {
  const token = parseCookies(req)[COOKIE];
  if (!token) return false;
  const row = db.prepare('SELECT expires_at FROM sessions WHERE token = ?').get(token);
  if (!row) return false;
  if (row.expires_at < Date.now()) { db.prepare('DELETE FROM sessions WHERE token = ?').run(token); return false; }
  return true;
}
// API guard: must be logged in; state-changing requests must carry the custom header (CSRF protection).
function requireOwner(req, res, next) {
  if (!isAuthed(req)) return res.status(401).json({ error: 'Not logged in' });
  if (req.method !== 'GET' && req.get('X-AE') !== '1') return res.status(403).json({ error: 'Bad request origin' });
  next();
}
function requireOwnerPage(req, res, next) {
  if (!isAuthed(req)) return res.redirect('/login');
  next();
}

module.exports = { hashPassword, verifyPassword, setOwner, getOwner, createSession, destroySession, isAuthed, requireOwner, requireOwnerPage };
