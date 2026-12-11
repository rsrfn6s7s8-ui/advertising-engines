'use strict';
const nodemailer = require('nodemailer');

function configured(s) { return !!(s.smtp_host && s.smtp_user && s.smtp_pass); }

async function sendMail(s, { to, subject, text }) {
  if (!configured(s)) throw new Error('Email (SMTP) is not set up in Settings → Notifications.');
  const t = nodemailer.createTransport({
    host: s.smtp_host, port: Number(s.smtp_port) || 587, secure: !!s.smtp_secure,
    auth: { user: s.smtp_user, pass: s.smtp_pass },
  });
  await t.sendMail({ from: s.smtp_from || s.smtp_user, to, subject, text });
}
// Fire-and-forget version that never breaks the request.
function trySend(s, msg) {
  if (!configured(s) || !msg.to) return;
  sendMail(s, msg).catch(err => console.error('[mail]', err.message));
}

module.exports = { sendMail, trySend, configured };
