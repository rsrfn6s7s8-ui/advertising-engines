'use strict';
// Usage: npm run set-owner -- you@example.com "your-strong-password"
// Creates the single owner login, or resets its email/password (also logs the owner out everywhere).
const { init } = require('../lib/db');
const { setOwner } = require('../lib/auth');
const [email, password] = process.argv.slice(2);
if (!email || !password) { console.error('Usage: npm run set-owner -- you@example.com "your-strong-password"'); process.exit(1); }
init().then(() => setOwner(email, password))
  .then(() => console.log(`Owner login set for ${email.toLowerCase()}`))
  .catch(e => { console.error(e.message); process.exit(1); });
