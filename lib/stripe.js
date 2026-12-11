'use strict';
// Minimal Stripe REST client (no SDK needed). Uses the secret key saved in Settings.
const crypto = require('crypto');

function flatten(obj, prefix, out = []) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === 'object') flatten(v, key, out);
    else out.push([key, String(v)]);
  }
  return out;
}

async function stripe(secretKey, method, path, params) {
  if (!secretKey) throw new Error('Stripe is not connected. Add your Stripe secret key in Payments → Processor.');
  let url = `https://api.stripe.com/v1${path}`;
  const opts = { method, headers: { Authorization: `Bearer ${secretKey}` } };
  if (params) {
    const body = new URLSearchParams(flatten(params)).toString();
    if (method === 'GET') url += `?${body}`;
    else { opts.body = body; opts.headers['Content-Type'] = 'application/x-www-form-urlencoded'; }
  }
  const r = await fetch(url, opts);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data?.error?.message || `Stripe error (${r.status})`);
  return data;
}

function verifyWebhook(rawBody, header, secret) {
  if (!secret || !header) return false;
  const parts = Object.fromEntries(header.split(',').map(p => p.split('=')).map(([k, ...v]) => [k, v.join('=')]));
  const t = parts.t; const sigs = header.split(',').filter(p => p.startsWith('v1=')).map(p => p.slice(3));
  if (!t || !sigs.length) return false;
  if (Math.abs(Date.now() / 1000 - Number(t)) > 600) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
  return sigs.some(s => s.length === expected.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(expected)));
}

const STATUS_MAP = {
  active: 'active', trialing: 'active',
  past_due: 'past_due', unpaid: 'past_due', incomplete: 'pending',
  canceled: 'cancelled', incomplete_expired: 'cancelled', paused: 'past_due',
};

module.exports = { stripe, verifyWebhook, STATUS_MAP };
