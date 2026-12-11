(() => {
'use strict';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const main = $('#main');
let currency = 'usd';
let campaignClients = [];

// ---------- utilities ----------
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (c, cur = currency) => new Intl.NumberFormat(undefined, { style: 'currency', currency: (cur || 'usd').toUpperCase() }).format((c || 0) / 100);
const date = (s) => s ? new Date(s.replace(' ', 'T') + (s.length > 10 && !s.endsWith('Z') ? 'Z' : '')).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '—';
const ago = (s) => {
  if (!s) return '';
  const d = (Date.now() - new Date(s.replace(' ', 'T') + 'Z')) / 1000;
  if (d < 60) return 'just now'; if (d < 3600) return `${Math.floor(d / 60)}m ago`; if (d < 86400) return `${Math.floor(d / 3600)}h ago`;
  if (d < 86400 * 7) return `${Math.floor(d / 86400)}d ago`; return date(s);
};
const COLORS = ['#ff5a1f', '#1d5bd8', '#138a4b', '#8a3ffc', '#d12771', '#0f8b8d', '#b26b00', '#3d4a5c'];
const avatar = (name) => { const n = String(name || '?'); let h = 0; for (const c of n) h = (h * 31 + c.charCodeAt(0)) >>> 0; return `<span class="avatar" style="background:${COLORS[h % COLORS.length]}">${esc(n.trim()[0]?.toUpperCase() || '?')}</span>`; };
const num = (n) => new Intl.NumberFormat().format(n || 0);
const statusLabel = { no_portal: 'No dashboard yet', invited: 'Invited', invite_expired: 'Invite expired', disabled: 'Access off', new: 'New', reviewing: 'Reviewing', accepted: 'Client', declined: 'Declined', active: 'Active', pending: 'Awaiting payment', past_due: 'Needs to pay', cancelled: 'Cancelled', not_setup: 'Not set up', inactive: 'Inactive' };
const pill = (s) => `<span class="pill ${esc(s)}">${esc(statusLabel[s] || s)}</span>`;
const offeringLabel = { services: 'Services', goods: 'Goods / products', both: 'Services & goods' };

async function api(path, opts = {}) {
  const o = { method: opts.method || 'GET', headers: { 'X-AE': '1' } };
  if (opts.form) o.body = opts.form;
  else if (opts.body !== undefined) { o.body = JSON.stringify(opts.body); o.headers['Content-Type'] = 'application/json'; }
  const r = await fetch('/api/owner' + path, o);
  if (r.status === 401) { location.href = '/login'; throw new Error('Logged out'); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `Request failed (${r.status})`);
  return data;
}
let toastTimer;
function toast(msg, err = false) {
  const t = $('#toast'); t.textContent = msg; t.className = 'toast' + (err ? ' err' : ''); t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.hidden = true, err ? 5000 : 2600);
}
async function busy(btn, fn) {
  const html = btn.innerHTML; btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> ' + html;
  try { return await fn(); } catch (e) { toast(e.message, true); } finally { btn.disabled = false; btn.innerHTML = html; }
}

// ---------- modal ----------
let onModalClose = null;
function openModal(html, { small = false, onClose = null } = {}) {
  $('#modal-body').innerHTML = html;
  $('.modal').classList.toggle('small', small);
  $('#modal').hidden = false; document.body.style.overflow = 'hidden';
  onModalClose = onClose;
  return $('#modal-body');
}
function closeModal() { $('#modal').hidden = true; document.body.style.overflow = ''; const f = onModalClose; onModalClose = null; f && f(); }
$('#modal-close').onclick = closeModal;
$('#modal').addEventListener('mousedown', e => { if (e.target.id === 'modal') closeModal(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') { if (!$('#lightbox').hidden) $('#lightbox').hidden = true; else if (!$('#modal').hidden) closeModal(); } });
$('#lightbox').onclick = () => $('#lightbox').hidden = true;
function lightbox(src) { $('#lightbox img').src = src; $('#lightbox').hidden = false; }

// Promise-based confirm dialog (stacks above other modals by replacing content temporarily)
function confirmDialog(message, { yes = 'Yes', no = 'No', danger = true } = {}) {
  return new Promise(resolve => {
    const wrap = document.createElement('div'); wrap.className = 'modal-backdrop'; wrap.style.zIndex = 65;
    wrap.innerHTML = `<div class="modal small"><h2 style="margin-right:0">${esc(message)}</h2><p style="color:var(--muted)">This can't be undone automatically.</p>
      <div class="btn-row" style="justify-content:flex-end;margin-top:20px"><button class="btn" data-a="no">${esc(no)}</button><button class="btn ${danger ? 'red' : 'primary'}" data-a="yes">${esc(yes)}</button></div></div>`;
    document.body.append(wrap);
    const done = (v) => { wrap.remove(); resolve(v); };
    wrap.addEventListener('click', e => { const a = e.target.dataset.a; if (a) done(a === 'yes'); else if (e.target === wrap) done(false); });
    wrap.querySelector('[data-a=yes]').focus();
  });
}

// ---------- routing ----------
const pages = { overview, leads, clients, payments, campaigns, settings };
async function route() {
  const tab = (location.hash.slice(1) || 'overview').split('?')[0];
  const fn = pages[tab] || overview;
  $$('nav a').forEach(a => a.classList.toggle('active', a.dataset.tab === (pages[tab] ? tab : 'overview')));
  $('#sidebar').classList.remove('open');
  if (!$('#modal').hidden) { onModalClose = null; closeModal(); }
  main.innerHTML = '<div class="empty">Loading…</div>'; window.scrollTo(0, 0);
  try { await fn(); } catch (e) { main.innerHTML = `<div class="notice">${esc(e.message)}</div>`; }
  refreshBadge();
}
window.addEventListener('hashchange', route);
$('#menu-toggle').onclick = () => $('#sidebar').classList.toggle('open');
$('#logout').onclick = async () => { await fetch('/api/logout', { method: 'POST' }); location.href = '/login'; };
async function refreshBadge() {
  try { const l = await api('/leads?status=new'); const b = $('#lead-badge'); b.textContent = l.length; b.hidden = !l.length; } catch {}
}

// =====================================================================
// OVERVIEW
// =====================================================================
async function overview() {
  const d = await api('/overview');
  currency = d.currency || 'usd';
  const hello = new Date().getHours() < 12 ? 'Good morning' : new Date().getHours() < 18 ? 'Good afternoon' : 'Good evening';
  main.innerHTML = `
    <div class="page-head"><div><h1>${hello} 👋</h1><p>Here's a quick look at everything in Advertising Engines.</p></div>
      <a class="btn" href="/" target="_blank" rel="noopener">Open questionnaire ↗</a></div>
    <div class="grid stats">
      <div class="card stat accent"><div class="label">Monthly recurring revenue</div><div class="value">${money(d.mrr_cents)}</div><div class="foot">${d.active_clients} paying client${d.active_clients === 1 ? '' : 's'}</div></div>
      <a class="card stat" href="#leads" style="text-decoration:none;color:inherit"><div class="label">New leads</div><div class="value">${d.counts.new}</div><div class="foot">${d.counts.reviewing} in review</div></a>
      <a class="card stat" href="#clients" style="text-decoration:none;color:inherit"><div class="label">Clients</div><div class="value">${d.counts.accepted}</div><div class="foot">${d.counts.declined} declined leads</div></a>
      <a class="card stat" href="#payments" style="text-decoration:none;color:inherit"><div class="label">Collected this month</div><div class="value">${money(d.collected_this_month_cents)}</div><div class="foot">${money(d.total_collected_cents)} all-time</div></a>
      <a class="card stat" href="#campaigns" style="text-decoration:none;color:inherit"><div class="label">Active campaigns</div><div class="value">${d.campaigns.active || 0}</div><div class="foot">${d.campaigns.total || 0} total</div></a>
    </div>
    ${d.past_due.length ? `<div class="notice"><b>Needs to pay:</b> ${d.past_due.map(c => `<a href="#payments">${esc(c.business_name)}</a> (${money(c.monthly_amount_cents)}/mo)`).join(', ')}</div>` : ''}
    ${d.no_portal.length ? `<div class="notice info"><b>Clients without their own dashboard yet:</b> ${d.no_portal.map(c => `<a href="#" data-lead="${c.id}">${esc(c.business_name)}</a>`).join(', ')}. Open them and press “Create dashboard invite”.</div>` : ''}
    ${d.not_setup.length ? `<div class="notice info"><b>No subscription set up yet:</b> ${d.not_setup.map(c => esc(c.business_name)).join(', ')}. <a href="#payments">Set up in Payments →</a></div>` : ''}
    <div class="grid two">
      <div class="card"><h3>Latest leads</h3><p class="desc">Newest questionnaire submissions</p>
        <div class="list">${d.recent_leads.map(l => `<div class="list-item" data-lead="${l.id}">${avatar(l.business_name)}<div class="li-main"><div class="li-title">${esc(l.business_name)}</div><div class="li-sub">${esc(l.contact_name)} · ${ago(l.created_at)}</div></div>${pill(l.status)}</div>`).join('') || '<div class="empty">No leads yet. Share your questionnaire link to get started!</div>'}</div>
      </div>
      <div class="grid" style="gap:16px">
        <div class="card"><h3>Recent payments</h3><p class="desc">Latest money in</p>
          <div class="list">${d.recent_payments.map(p => `<div class="list-item" data-lead="${p.lead_id}"><div class="li-main"><div class="li-title">${esc(p.business_name)}</div><div class="li-sub">${esc(p.method || '')} · ${date(p.paid_at)}</div></div><b>${money(p.amount_cents, p.currency)}</b></div>`).join('') || '<div class="empty">No payments yet.</div>'}</div>
        </div>
        <div class="card"><h3>Activity</h3>
          <div class="list">${d.activity.map(a => `<div class="list-item" ${a.lead_id ? `data-lead="${a.lead_id}"` : ''}><div class="li-main"><div class="li-sub" style="color:var(--ink);white-space:normal">${esc(a.message)}</div><div class="li-sub">${ago(a.created_at)}</div></div></div>`).join('') || '<div class="empty">Nothing yet.</div>'}</div>
        </div>
      </div>
    </div>`;
  $$('[data-lead]', main).forEach(el => el.onclick = (e) => { e.preventDefault(); showLead(el.dataset.lead); });
}

// =====================================================================
// LEAD / CLIENT DETAIL (shared)
// =====================================================================
async function showLead(id, after) {
  const l = await api('/leads/' + id);
  const isClient = l.status === 'accepted';
  const sub = l.subscription;
  const body = openModal(`
    <h2>${esc(l.business_name)}</h2>
    <div class="detail-head">${pill(l.status)} <span>Submitted ${date(l.created_at)}</span>${l.accepted_at ? `<span>· Client since ${date(l.accepted_at)}</span>` : ''}</div>

    <div class="section"><h4>Business</h4><dl class="kv">
      <dt>Business name</dt><dd>${esc(l.business_name)}</dd>
      <dt>Description</dt><dd>${esc(l.description) || '—'}</dd>
      <dt>Address</dt><dd>${l.address ? `${esc(l.address)} · <a href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(l.address)}" target="_blank" rel="noopener">map ↗</a>` : '—'}</dd>
      <dt>New business?</dt><dd>${l.is_new_business === 'yes' ? 'Yes, new' : l.is_new_business === 'no' ? 'No, established' : '—'}</dd>
      <dt>Offers</dt><dd>${esc(offeringLabel[l.offering_type] || '—')}</dd>
      <dt>Services / goods</dt><dd>${esc(l.offering_details) || '—'}</dd>
    </dl></div>

    <div class="section"><h4>Photos (${l.photos.length})</h4>
      ${l.photos.length ? `<div class="photo-grid">${l.photos.map(p => `<img src="/api/owner/photos/${p.id}" alt="${esc(p.original_name)}" loading="lazy">`).join('')}</div>` : '<div style="color:var(--muted)">No photos provided.</div>'}
    </div>

    <div class="section"><h4>Wants from us</h4>
      <div class="tags">${l.services_wanted.map(s => `<span class="tag">${esc(s)}</span>`).join('') || '—'}</div>
      ${l.services_other ? `<p style="white-space:pre-wrap;margin:8px 0 0">${esc(l.services_other)}</p>` : ''}
    </div>

    <div class="section"><h4>Contact</h4><dl class="kv">
      <dt>Name</dt><dd>${esc(l.contact_name)}</dd>
      <dt>Business name</dt><dd>${esc(l.contact_business_name)}</dd>
      <dt>Email</dt><dd><a href="mailto:${esc(l.email)}">${esc(l.email)}</a></dd>
      <dt>Phone</dt><dd>${l.phone ? `<a href="tel:${esc(l.phone)}">${esc(l.phone)}</a>` : '—'}</dd>
    </dl></div>

    ${isClient ? `<div class="section"><h4>Subscription</h4>
      <dl class="kv">
        <dt>Status</dt><dd>${pill(sub?.effective_status || 'not_setup')}</dd>
        <dt>Monthly</dt><dd>${sub && sub.monthly_amount_cents ? money(sub.monthly_amount_cents, sub.currency) : '—'} ${sub ? `<span style="color:var(--muted)">(${esc(sub.processor)})</span>` : ''}</dd>
        <dt>Total paid</dt><dd><b>${money(l.total_paid_cents)}</b> across ${l.payments.length} payment${l.payments.length === 1 ? '' : 's'}</dd>
        <dt>Next due</dt><dd>${sub?.effective_status === 'cancelled' ? 'Cancelled ' + date(sub.cancelled_at) : date(sub?.next_due_date)}</dd>
      </dl>
      <div class="btn-row" style="margin-top:12px"><a class="btn sm" href="#payments" data-close>Manage in Payments →</a><button class="btn sm" data-campaign>Make a campaign →</button></div>
    </div>

    <div class="section"><h4>Client dashboard</h4>
      <div class="portal-box">
        <div style="flex:1;min-width:220px">
          <div>${pill(l.portal.status === 'none' ? 'no_portal' : l.portal.status)} ${l.portal.email ? `<span class="li-sub" style="display:inline">${esc(l.portal.email)}</span>` : ''}</div>
          <div class="li-sub" style="margin-top:4px;white-space:normal">${{
            none: 'This client can\'t see their dashboard yet. Create an invite link and send it to them.',
            invited: 'Invite sent. Waiting for them to choose a password.',
            invite_expired: 'Their invite link expired. Create a new one.',
            active: `They can log in. Last login: ${l.portal.last_login_at ? ago(l.portal.last_login_at) : 'never'}.`,
            disabled: 'Access is turned off. They can\'t log in.',
          }[l.portal.status]}</div>
        </div>
        <div class="btn-row">
          ${l.portal.status === 'disabled' ? '<button class="btn sm green" data-portal-access="0">Turn access back on</button>' : `
            <button class="btn sm ${l.portal.status === 'none' ? 'primary' : ''}" data-invite>${l.portal.status === 'none' ? 'Create dashboard invite' : l.portal.status === 'active' ? 'Send password reset link' : 'New invite link'}</button>
            ${l.portal.status !== 'none' ? '<button class="btn sm danger-ghost" data-portal-access="1">Turn off access</button>' : ''}`}
        </div>
      </div>
      <div id="invite-out"></div>
    </div>

    <div class="section"><h4>Ads & stats <span style="text-transform:none;letter-spacing:0;font-weight:500">(shown on their dashboard)</span></h4>
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px">
        <b>Ads:</b> ${pill(l.ads_active ? 'active' : 'inactive')}
        ${l.campaigns.map(c => `<button class="status-toggle pill ${c.status}" data-camp-toggle="${c.id}" data-on="${c.status === 'active' ? 1 : 0}" title="Click to turn ${c.status === 'active' ? 'off' : 'on'}">Campaign #${c.id}: ${c.status === 'active' ? 'Active' : 'Inactive'}</button>`).join('') || '<span class="li-sub">No campaigns linked yet. <a href="#campaigns" data-close>Make one →</a></span>'}
      </div>
      ${l.stats.length ? `<div class="mini-stats">
          <div><span>Reach</span><b>${num(l.stat_totals.reach)}</b></div><div><span>Impressions</span><b>${num(l.stat_totals.impressions)}</b></div>
          <div><span>Clicks</span><b>${num(l.stat_totals.clicks)}</b></div><div><span>CTR</span><b>${l.stat_totals.ctr.toFixed(2)}%</b></div>
          <div><span>Results</span><b>${num(l.stat_totals.results)}</b></div><div><span>Spend</span><b>${money(l.stat_totals.spend_cents)}</b></div></div>
        <div class="table-wrap"><table><thead><tr><th>Period</th><th class="num">Reach</th><th class="num">Clicks</th><th class="num">Results</th><th class="num">Spend</th><th></th></tr></thead><tbody>
          ${l.stats.map(s => `<tr><td>${esc(s.period_label || '')}<div class="li-sub">${s.start_date ? date(s.start_date) + (s.end_date ? ' – ' + date(s.end_date) : '') : ''}</div></td><td class="num">${num(s.reach)}</td><td class="num">${num(s.clicks)}</td><td class="num">${num(s.results)} <span class="li-sub">${esc(s.result_label || '')}</span></td><td class="num">${money(s.spend_cents)}</td>
            <td style="text-align:right"><button class="btn sm danger-ghost" data-delstat="${s.id}">Remove</button></td></tr>`).join('')}
        </tbody></table></div>` : '<div class="li-sub" style="margin-bottom:8px">No stats yet. Add numbers from Meta Ads Manager whenever you have them.</div>'}
      <details class="stat-form"><summary class="btn sm">+ Add ad stats</summary>
        <form id="stat-form" style="margin-top:12px">
          <div class="form-row">
            <div class="field"><label>Period name</label><input type="text" name="period_label" placeholder="e.g. Week 1, January" required></div>
            <div class="field"><label>Campaign</label><select name="campaign_id"><option value="">All / not specific</option>${l.campaigns.map(c => `<option value="${c.id}">Campaign #${c.id} (${date(c.created_at)})</option>`).join('')}</select></div>
          </div>
          <div class="form-row">
            <div class="field"><label>Start date</label><input type="date" name="start_date"></div>
            <div class="field"><label>End date</label><input type="date" name="end_date"></div>
          </div>
          <div class="form-row three">
            <div class="field"><label>Impressions</label><input type="number" min="0" name="impressions"></div>
            <div class="field"><label>Reach</label><input type="number" min="0" name="reach"></div>
            <div class="field"><label>Clicks</label><input type="number" min="0" name="clicks"></div>
          </div>
          <div class="form-row three">
            <div class="field"><label>Amount spent</label><input type="number" min="0" step="0.01" name="spend"></div>
            <div class="field"><label>Results</label><input type="number" min="0" name="results"></div>
            <div class="field"><label>Result type</label><select name="result_label"><option>leads</option><option>calls</option><option>messages</option><option>bookings</option><option>purchases</option><option>link clicks</option><option>store visits</option><option>other</option></select></div>
          </div>
          <div class="field"><label>Note for the client <span class="hint" style="display:inline">(optional, they will see it)</span></label><input type="text" name="notes" maxlength="1000"></div>
          <button class="btn primary" type="submit">Save stats</button>
        </form>
      </details>
    </div>` : ''}

    <div class="section"><h4>Private notes</h4>
      <textarea id="notes" placeholder="Only you can see these notes">${esc(l.notes)}</textarea>
      <div style="text-align:right;margin-top:6px"><button class="btn sm" id="save-notes">Save notes</button></div>
    </div>

    <div class="decision">
      <span class="grow">${isClient ? 'Client status' : 'Decision'}</span>
      <button class="btn green" data-status="accepted" ${l.status === 'accepted' ? 'disabled' : ''}>✓ Accept</button>
      <button class="btn amber" data-status="reviewing" ${l.status === 'reviewing' ? 'disabled' : ''}>Reviewing</button>
      <button class="btn red" data-status="declined" ${l.status === 'declined' ? 'disabled' : ''}>✕ Decline</button>
    </div>
    <div style="margin-top:14px;text-align:right"><button class="btn sm danger-ghost" id="delete-lead">Delete permanently</button></div>
  `, { onClose: after || (() => route()) });

  $$('.photo-grid img', body).forEach(img => img.onclick = () => lightbox(img.src));
  $$('[data-close]', body).forEach(a => a.addEventListener('click', () => { onModalClose = null; closeModal(); }));
  $('[data-campaign]', body)?.addEventListener('click', () => { onModalClose = null; closeModal(); sessionStorage.setItem('campaignLead', l.id); location.hash = '#campaigns'; if (location.hash === '#campaigns') route(); });
  const reopen = () => { onModalClose = after || (() => route()); return showLead(id, after); };
  $('[data-invite]', body)?.addEventListener('click', async () => {
    const cfg = await api('/settings');
    const html = `<h2>Client dashboard invite</h2><p style="color:var(--muted);margin-top:0">${esc(l.business_name)} will log in with this email and choose their own password.</p>
      <div class="field"><label>Login email</label><input type="email" id="inv-email" value="${esc(l.portal.email || l.email)}"></div>
      ${cfg.smtp_configured ? '<label class="switch"><input type="checkbox" id="inv-send" checked> Email the invite to them now</label>' : '<div class="notice info">Email isn\'t set up, so you\'ll get a link to copy and send them yourself (text, WhatsApp, email…). You can set up free email in Settings.</div>'}
      <div class="btn-row" style="justify-content:flex-end"><button class="btn" id="inv-cancel">Back</button><button class="btn primary" id="inv-go">Create invite link</button></div>`;
    const m = openModal(html, { small: true, onClose: reopen });
    $('#inv-cancel', m).onclick = closeModal;
    $('#inv-go', m).onclick = (ev) => busy(ev.currentTarget, async () => {
      const r = await api(`/clients/${id}/portal-invite`, { method: 'POST', body: { email: $('#inv-email', m).value, send_email: !!$('#inv-send', m)?.checked } });
      openModal(`<h2>Invite link ready ${r.emailed ? '✉️' : ''}</h2>
        <p style="margin-top:0">${r.emailed ? 'We emailed this link to the client. You can also copy it:' : 'Send this link to the client. It lets them choose their password:'}</p>
        <input type="text" readonly value="${esc(r.link)}" onclick="this.select()">
        <p class="li-sub" style="white-space:normal;margin-top:10px">After that, they log in any time at <b>${esc(r.login_url)}</b></p>
        <div class="btn-row" style="justify-content:flex-end;margin-top:14px"><button class="btn primary" id="inv-copy">Copy link</button></div>`, { small: true, onClose: reopen });
      $('#inv-copy').onclick = async () => { await navigator.clipboard.writeText(r.link); toast('Invite link copied'); };
    });
  });
  $$('[data-portal-access]', body).forEach(b => b.onclick = async () => {
    const disable = b.dataset.portalAccess === '1';
    if (disable && !await confirmDialog(`Turn off dashboard access for ${l.business_name}?`, { yes: 'Turn off' })) return;
    await busy(b, async () => { await api(`/clients/${id}/portal-access`, { method: 'POST', body: { disabled: disable } }); toast(disable ? 'Access turned off' : 'Access turned on'); reopen(); });
  });
  $$('[data-camp-toggle]', body).forEach(b => b.onclick = () => busy(b, async () => {
    await api('/campaigns/' + b.dataset.campToggle, { method: 'PATCH', body: { status: b.dataset.on === '1' ? 'inactive' : 'active' } }); reopen();
  }));
  $$('[data-delstat]', body).forEach(b => b.onclick = async () => {
    if (!await confirmDialog('Remove these stats? The client will no longer see them.', { yes: 'Remove' })) return;
    await api('/stats/' + b.dataset.delstat, { method: 'DELETE' }); toast('Stats removed'); reopen();
  });
  $('#stat-form', body)?.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(e.target.querySelector('[type=submit]'), async () => {
      await api(`/clients/${id}/stats`, { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
      toast('Stats saved. The client can see them now.'); reopen();
    });
  });
  $('#save-notes', body).onclick = (e) => busy(e.currentTarget, async () => { await api('/leads/' + id, { method: 'PATCH', body: { notes: $('#notes', body).value } }); toast('Notes saved'); });
  $$('[data-status]', body).forEach(b => b.onclick = async () => {
    const status = b.dataset.status;
    if (status === 'declined' && l.status === 'accepted' && sub && ['active', 'pending', 'past_due'].includes(sub.effective_status)) {
      if (!await confirmDialog(`${l.business_name} still has a live subscription. Decline anyway? (Cancel their subscription in Payments.)`, { yes: 'Decline anyway' })) return;
    }
    await busy(b, async () => {
      await api(`/leads/${id}/status`, { method: 'POST', body: { status } });
      toast(status === 'accepted' ? `${l.business_name} is now a client 🎉` : `Marked as ${statusLabel[status].toLowerCase()}`);
      onModalClose = after || (() => route());
      showLead(id, after);
    });
  });
  $('#delete-lead', body).onclick = async () => {
    if (!await confirmDialog(`Are you sure you want to permanently delete ${l.business_name}?`, { yes: 'Delete' })) return;
    await api('/leads/' + id, { method: 'DELETE' }); toast('Deleted'); closeModal();
  };
}

// =====================================================================
// NEW LEADS
// =====================================================================
let leadFilter = 'new,reviewing';
async function leads() {
  main.innerHTML = `
    <div class="page-head"><div><h1>New Leads</h1><p>Everyone who completed the questionnaire and contact page. Click a business to review it.</p></div></div>
    <div class="toolbar">
      <div class="tabs-inline" id="lead-filter">
        <button data-f="new,reviewing">Open</button><button data-f="new">New</button><button data-f="reviewing">Reviewing</button><button data-f="declined">Declined</button>
      </div>
      <input type="search" id="lead-q" placeholder="Search name or email…">
    </div>
    <div id="lead-list"></div>`;
  const draw = async () => {
    if (!$('#lead-list')) return; // user switched tabs
    $$('#lead-filter button').forEach(b => b.classList.toggle('on', b.dataset.f === leadFilter));
    const rows = await api(`/leads?status=${leadFilter}&q=${encodeURIComponent($('#lead-q').value)}`);
    if (!$('#lead-list')) return;
    $('#lead-list').innerHTML = rows.length ? `<div class="lead-grid">${rows.map(l => `
      <div class="card lead-card" data-id="${l.id}" tabindex="0">
        <div class="top">${avatar(l.business_name)}<div style="min-width:0;flex:1"><h4>${esc(l.business_name)}</h4><div class="li-sub">${esc(l.contact_name)} · ${esc(l.email)}</div></div>${pill(l.status)}</div>
        <div class="tags">${l.services_wanted.slice(0, 4).map(s => `<span class="tag">${esc(s)}</span>`).join('')}</div>
        <div class="meta"><span>📷 ${l.photo_count} photo${l.photo_count === 1 ? '' : 's'}</span><span>${ago(l.created_at)}</span></div>
      </div>`).join('')}</div>` : `<div class="card empty">No leads here yet.${leadFilter.includes('new') ? ' When someone fills out the questionnaire and contact page, they show up here automatically.' : ''}</div>`;
    $$('.lead-card').forEach(c => { c.onclick = () => showLead(c.dataset.id, draw); c.onkeydown = e => { if (e.key === 'Enter') c.click(); }; });
  };
  $$('#lead-filter button').forEach(b => b.onclick = () => { leadFilter = b.dataset.f; draw(); });
  let t; $('#lead-q').oninput = () => { clearTimeout(t); t = setTimeout(draw, 250); };
  await draw();
}

// =====================================================================
// CLIENTS
// =====================================================================
async function clients() {
  const rows = await api('/clients');
  main.innerHTML = `
    <div class="page-head"><div><h1>Clients</h1><p>${rows.length} business${rows.length === 1 ? '' : 'es'} you've accepted. Click a business name to see everything about it.</p></div>
      <input type="search" id="client-q" placeholder="Search clients…" style="max-width:260px"></div>
    <div class="card"><div class="table-wrap"><table>
      <thead><tr><th>Business</th><th>Contact</th><th>Ads</th><th>Plan</th><th class="num">Monthly</th><th class="num">Total paid</th><th>Their dashboard</th><th>Client since</th></tr></thead>
      <tbody id="client-rows"></tbody></table></div></div>`;
  const draw = () => {
    const q = $('#client-q').value.toLowerCase();
    const list = rows.filter(r => !q || [r.business_name, r.contact_name, r.email].join(' ').toLowerCase().includes(q));
    $('#client-rows').innerHTML = list.map(c => `<tr>
      <td><div style="display:flex;align-items:center;gap:10px">${avatar(c.business_name)}<button class="biz-link" data-id="${c.id}">${esc(c.business_name)}</button></div></td>
      <td>${esc(c.contact_name)}<div class="li-sub">${esc(c.email)}</div></td>
      <td>${pill(c.active_campaigns ? 'active' : 'inactive')}</td>
      <td>${pill(c.effective_status)}</td>
      <td class="num">${c.monthly_amount_cents ? money(c.monthly_amount_cents, c.currency) : '—'}</td>
      <td class="num">${money(c.total_paid_cents)}</td>
      <td>${pill(c.portal_status || 'no_portal')}</td>
      <td>${date(c.accepted_at)}</td></tr>`).join('') || `<tr><td colspan="8" class="empty">No clients yet. Accept a lead in the New Leads tab and they'll appear here.</td></tr>`;
    $$('.biz-link').forEach(b => b.onclick = () => showLead(b.dataset.id));
  };
  $('#client-q').oninput = draw;
  draw();
}

// =====================================================================
// PAYMENTS
// =====================================================================
async function payments() {
  const d = await api('/payments');
  currency = d.currency;
  const live = d.clients.filter(c => ['active', 'past_due'].includes(c.effective_status));
  const mrr = live.reduce((a, c) => a + (c.monthly_amount_cents || 0), 0);
  const total = d.clients.reduce((a, c) => a + c.total_paid_cents, 0);
  const pastDue = d.clients.filter(c => c.effective_status === 'past_due');
  const cancelled = d.clients.filter(c => c.effective_status === 'cancelled');

  main.innerHTML = `
    <div class="page-head"><div><h1>Payments</h1><p>Subscriptions, who has paid what, and who still needs to pay.</p></div>
      ${d.stripe_connected ? '<button class="btn" id="sync">↻ Sync with Stripe</button>' : ''}</div>
    <div class="grid stats">
      <div class="card stat accent"><div class="label">Monthly recurring</div><div class="value">${money(mrr)}</div><div class="foot">${live.length} live subscription${live.length === 1 ? '' : 's'}</div></div>
      <div class="card stat"><div class="label">Total collected</div><div class="value">${money(total)}</div><div class="foot">all clients, all time</div></div>
      <div class="card stat"><div class="label">Needs to pay</div><div class="value" style="color:${pastDue.length ? 'var(--amber)' : 'inherit'}">${pastDue.length}</div><div class="foot">${money(pastDue.reduce((a, c) => a + c.monthly_amount_cents, 0))} overdue / mo</div></div>
      <div class="card stat"><div class="label">Cancelled</div><div class="value">${cancelled.length}</div><div class="foot">clients</div></div>
    </div>

    <div class="card" style="margin-bottom:16px">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:16px;flex-wrap:wrap">
        <div><h3>Payment processor</h3><p class="desc" style="margin:0">${d.stripe_connected
          ? `<span class="secret-set">● Stripe connected</span>${d.webhook_set ? ' · webhook on (payments update automatically)' : ' · no webhook yet. Press “Sync with Stripe” to pull updates.'}`
          : 'Not connected. You can still track payments manually (cash, Zelle, Cash App, check…).'}</p></div>
        <button class="btn ${d.stripe_connected ? '' : 'dark'}" id="processor-btn">${d.stripe_connected ? 'Manage processor' : '+ Add payment processor'}</button>
      </div>
    </div>

    <div class="card" style="margin-bottom:16px"><h3>Client subscriptions</h3><p class="desc">After you accept a lead, set up their monthly plan here.</p>
      <div class="table-wrap"><table>
        <thead><tr><th>Business</th><th>Status</th><th class="num">Monthly</th><th class="num">Total paid</th><th>Last paid</th><th>Next due</th><th></th></tr></thead>
        <tbody>${d.clients.map(c => `<tr>
          <td><button class="biz-link" data-open="${c.id}">${esc(c.business_name)}</button><div class="li-sub">${esc(c.processor || '')}</div></td>
          <td>${pill(c.effective_status)}</td>
          <td class="num">${c.monthly_amount_cents ? money(c.monthly_amount_cents, c.currency) : '—'}</td>
          <td class="num"><b>${money(c.total_paid_cents)}</b></td>
          <td>${date(c.last_paid_at)}</td>
          <td>${c.effective_status === 'cancelled' ? `<span class="li-sub">cancelled ${date(c.cancelled_at)}</span>` : date(c.next_due_date)}</td>
          <td><div class="btn-row" style="justify-content:flex-end;flex-wrap:nowrap">
            ${['not_setup', 'cancelled', undefined, null].includes(c.sub_status) || !c.sub_status ? `<button class="btn sm primary" data-setup="${c.id}">Set up subscription</button>` : ''}
            ${c.sub_status === 'pending' && c.checkout_url ? `<button class="btn sm" data-copy="${esc(c.checkout_url)}">Copy pay link</button><button class="btn sm" data-email="${c.id}">Email link</button>` : ''}
            ${c.sub_status === 'pending' ? `<button class="btn sm" data-setup="${c.id}">Change</button>` : ''}
            <button class="btn sm" data-pay="${c.id}">+ Record payment</button>
            ${['active', 'past_due', 'pending'].includes(c.sub_status) ? `<button class="btn sm danger-ghost" data-cancel="${c.id}">Cancel</button>` : ''}
          </div></td></tr>`).join('') || '<tr><td colspan="7" class="empty">No clients yet. Accept a lead first.</td></tr>'}</tbody>
      </table></div></div>

    <div class="card"><h3>Payment history</h3><p class="desc">Every payment received (Stripe payments appear automatically after a sync or webhook)</p>
      <div class="table-wrap"><table>
        <thead><tr><th>Date</th><th>Business</th><th>Method</th><th>Reference</th><th class="num">Amount</th><th></th></tr></thead>
        <tbody>${d.payments.map(p => `<tr><td>${date(p.paid_at)}</td><td>${esc(p.business_name)}</td><td>${esc(p.method)}</td><td class="li-sub">${esc(p.reference || p.note || '')}</td><td class="num"><b>${money(p.amount_cents, p.currency)}</b></td>
          <td style="text-align:right">${p.method !== 'stripe' ? `<button class="btn sm danger-ghost" data-delpay="${p.id}">Remove</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">No payments recorded yet.</td></tr>'}</tbody>
      </table></div></div>`;

  const byId = (id) => d.clients.find(c => String(c.id) === String(id));
  $('#sync')?.addEventListener('click', e => busy(e.currentTarget, async () => { const r = await api('/payments/sync', { method: 'POST' }); toast(`Synced ${r.synced} Stripe customer${r.synced === 1 ? '' : 's'}`); payments(); }));
  $('#processor-btn').onclick = () => processorModal(d);
  $$('[data-open]').forEach(b => b.onclick = () => showLead(b.dataset.open, payments));
  $$('[data-setup]').forEach(b => b.onclick = () => setupModal(byId(b.dataset.setup), d));
  $$('[data-pay]').forEach(b => b.onclick = () => recordPaymentModal(byId(b.dataset.pay)));
  $$('[data-copy]').forEach(b => b.onclick = async () => { await navigator.clipboard.writeText(b.dataset.copy); toast('Payment link copied. Send it to your client.'); });
  $$('[data-email]').forEach(b => b.onclick = () => busy(b, async () => { await api(`/clients/${b.dataset.email}/email-payment-link`, { method: 'POST' }); toast('Payment link emailed'); }));
  $$('[data-delpay]').forEach(b => b.onclick = async () => { if (await confirmDialog('Remove this payment record?', { yes: 'Remove' })) { await api('/payments/' + b.dataset.delpay, { method: 'DELETE' }); payments(); } });
  $$('[data-cancel]').forEach(b => b.onclick = async () => {
    const c = byId(b.dataset.cancel);
    if (!await confirmDialog(`Are you sure you want to cancel ${c.business_name}?`, { yes: 'Yes, cancel', no: 'No, keep' })) return;
    await busy(b, async () => { await api(`/clients/${c.id}/cancel`, { method: 'POST' }); toast(`${c.business_name}'s subscription was cancelled`); payments(); });
  });
}

function processorModal(d) {
  const body = openModal(`
    <h2>Payment processor</h2>
    <p style="color:var(--muted);margin-top:0">Connect <b>Stripe</b> so clients can pay a monthly subscription by card. Stripe has no monthly fee; it only takes a small cut of each payment. You can also track payments manually without any processor.</p>
    <div class="field"><label>Default processor for new subscriptions</label>
      <select id="proc"><option value="manual">Manual (I record payments myself)</option><option value="stripe" ${d.processor === 'stripe' ? 'selected' : ''}>Stripe (card subscription)</option></select></div>
    <div class="field"><label>Stripe secret key ${d.stripe_connected ? '<span class="secret-set">● saved</span>' : ''}</label>
      <input type="password" id="sk" placeholder="${d.stripe_connected ? 'Leave blank to keep current key' : 'sk_test_… or sk_live_…'}" autocomplete="off">
      <span class="hint">Stripe Dashboard → Developers → API keys. Start with a <b>test</b> key (sk_test_) to try it safely.</span></div>
    <div class="field"><label>Webhook signing secret <span class="hint" style="display:inline">(optional, for automatic updates)</span> ${d.webhook_set ? '<span class="secret-set">● saved</span>' : ''}</label>
      <input type="password" id="wh" placeholder="whsec_…" autocomplete="off">
      <span class="hint">In Stripe → Developers → Webhooks, add endpoint <code>${esc(d.webhook_url)}</code> with events <code>checkout.session.completed</code>, <code>invoice.paid</code>, <code>customer.subscription.updated</code>, <code>customer.subscription.deleted</code>. Only works once your site is online at a public address.</span></div>
    <div class="btn-row" style="justify-content:space-between;margin-top:18px">
      ${d.stripe_connected ? '<button class="btn danger-ghost" id="disc">Disconnect Stripe</button>' : '<span></span>'}
      <button class="btn primary" id="save-proc">Save</button></div>`, { small: false, onClose: payments });
  $('#save-proc', body).onclick = (e) => busy(e.currentTarget, async () => {
    await api('/payments/processor', { method: 'POST', body: { processor: $('#proc').value, stripe_secret_key: $('#sk').value.trim(), stripe_webhook_secret: $('#wh').value.trim() } });
    toast('Payment processor saved'); closeModal();
  });
  $('#disc', body)?.addEventListener('click', async () => {
    if (!await confirmDialog('Disconnect Stripe? Existing Stripe subscriptions keep running in Stripe.', { yes: 'Disconnect' })) return;
    await api('/payments/processor', { method: 'POST', body: { disconnect: true } }); toast('Stripe disconnected'); closeModal();
  });
}

function setupModal(c, d) {
  const defaultProc = d.stripe_connected && d.processor === 'stripe' ? 'stripe' : 'manual';
  const body = openModal(`
    <h2>Subscription for ${esc(c.business_name)}</h2>
    <div class="field"><label>Monthly amount (${esc(currency.toUpperCase())})</label><input type="number" min="1" step="0.01" id="amt" value="${c.monthly_amount_cents ? (c.monthly_amount_cents / 100).toFixed(2) : ''}" placeholder="e.g. 299"></div>
    <div class="field"><label>How will they pay?</label>
      <select id="sp"><option value="manual">Manual: I'll record payments (cash, Zelle, check…)</option><option value="stripe" ${defaultProc === 'stripe' ? 'selected' : ''} ${d.stripe_connected ? '' : 'disabled'}>Stripe: card subscription, billed automatically${d.stripe_connected ? '' : ' (connect Stripe first)'}</option></select></div>
    <div class="field" id="start-wrap"><label>First payment due</label><input type="date" id="start" value="${new Date().toISOString().slice(0, 10)}"></div>
    <div class="notice info" id="stripe-note" hidden>We'll create a secure Stripe checkout link. Send it to ${esc(c.contact_name || 'the client')}; once they pay, their subscription becomes <b>Active</b> and renews monthly.</div>
    <div class="btn-row" style="justify-content:flex-end"><button class="btn" id="cx">Close</button><button class="btn primary" id="go">Create subscription</button></div>`, { small: true, onClose: payments });
  const sync = () => { const s = $('#sp').value === 'stripe'; $('#start-wrap').hidden = s; $('#stripe-note').hidden = !s; };
  $('#sp').onchange = sync; sync();
  $('#cx', body).onclick = closeModal;
  $('#go', body).onclick = (e) => busy(e.currentTarget, async () => {
    const r = await api(`/clients/${c.id}/subscription`, { method: 'POST', body: { amount: $('#amt').value, processor: $('#sp').value, start_date: $('#start').value } });
    const url = r.lead.subscription?.checkout_url;
    if (url) {
      openModal(`<h2>Payment link ready</h2><p>Send this secure Stripe link to <b>${esc(r.lead.contact_name)}</b> (${esc(r.lead.email)}):</p>
        <input type="text" readonly value="${esc(url)}" id="plink" onclick="this.select()">
        <div class="btn-row" style="justify-content:flex-end;margin-top:14px"><button class="btn" id="em">Email it to them</button><button class="btn primary" id="cp">Copy link</button></div>`, { small: true, onClose: payments });
      $('#cp').onclick = async () => { await navigator.clipboard.writeText(url); toast('Copied'); };
      $('#em').onclick = (ev) => busy(ev.currentTarget, async () => { await api(`/clients/${c.id}/email-payment-link`, { method: 'POST' }); toast('Emailed'); });
    } else { toast('Subscription created'); closeModal(); }
  });
}

function recordPaymentModal(c) {
  const body = openModal(`
    <h2>Record a payment</h2><p style="color:var(--muted);margin-top:0">${esc(c.business_name)}</p>
    <div class="form-row">
      <div class="field"><label>Amount</label><input type="number" min="0.01" step="0.01" id="pa" value="${c.monthly_amount_cents ? (c.monthly_amount_cents / 100).toFixed(2) : ''}"></div>
      <div class="field"><label>Date paid</label><input type="date" id="pd" value="${new Date().toISOString().slice(0, 10)}"></div>
    </div>
    <div class="form-row">
      <div class="field"><label>Method</label><select id="pm"><option>cash</option><option>zelle</option><option>cash app</option><option>venmo</option><option>paypal</option><option>check</option><option>bank transfer</option><option>card</option><option>other</option></select></div>
      <div class="field"><label>Reference <span class="hint" style="display:inline">(optional)</span></label><input type="text" id="pr" placeholder="check #, txn id…"></div>
    </div>
    <div class="field"><label>Note <span class="hint" style="display:inline">(optional)</span></label><input type="text" id="pn"></div>
    <div class="btn-row" style="justify-content:flex-end"><button class="btn primary" id="save-pay">Save payment</button></div>`, { small: true, onClose: payments });
  $('#save-pay', body).onclick = (e) => busy(e.currentTarget, async () => {
    await api(`/clients/${c.id}/payments`, { method: 'POST', body: { amount: $('#pa').value, paid_at: $('#pd').value, method: $('#pm').value, reference: $('#pr').value, note: $('#pn').value } });
    toast('Payment recorded'); closeModal();
  });
}

// =====================================================================
// CAMPAIGNS / ADVERTISEMENT
// =====================================================================
async function campaigns() {
  const [list, clientList, openLeads, cfg] = await Promise.all([api('/campaigns'), api('/clients'), api('/leads?status=new,reviewing'), api('/settings')]);
  const sources = [...clientList.map(c => ({ id: c.id, name: c.business_name, kind: 'Client' })), ...openLeads.map(l => ({ id: l.id, name: l.business_name, kind: 'Lead' }))];
  const preselect = sessionStorage.getItem('campaignLead'); sessionStorage.removeItem('campaignLead');

  campaignClients = clientList;
  // One row per business in the status box (a business is active if any of its campaigns is active).
  // Campaigns linked to a client are grouped by that client; this is the same Active/Inactive the client sees.
  const byBiz = new Map();
  for (const c of list) { const k = c.lead_id ? 'L' + c.lead_id : 'N' + c.business_name.trim().toLowerCase(); if (!byBiz.has(k)) byBiz.set(k, []); byBiz.get(k).push(c); }

  main.innerHTML = `
    <div class="page-head"><div><h1>Campaigns / Advertisement</h1><p>Paste a business's name, description and photos, and Grok writes ads plus a Meta Ads campaign plan for you.</p></div></div>
    ${cfg.xai_api_key ? '' : '<div class="notice">Grok isn\'t connected yet. Add your xAI API key in <a href="#settings">Settings → AI / Grok</a>. (The xAI API is billed by xAI based on usage; nothing is purchased by this site.)</div>'}
    <div class="camp-layout">
      <div>
        <form class="card" id="camp-form">
          <h3>Create a new ad & campaign</h3><p class="desc">Start from a client/lead to auto-fill, or paste everything in manually.</p>
          <div class="field"><label>Start from a client or lead <span class="hint" style="display:inline">(optional)</span></label>
            <select name="lead_id" id="src"><option value="">— Paste manually —</option>${sources.map(s => `<option value="${s.id}" ${String(s.id) === preselect ? 'selected' : ''}>${esc(s.name)} (${s.kind})</option>`).join('')}</select></div>
          <div class="field"><label>Business name</label><input type="text" name="business_name" id="cb-name" required></div>
          <div class="field"><label>Business description</label><textarea name="description" id="cb-desc" placeholder="What they do, what makes them different, any offers or promotions…"></textarea></div>
          <div class="field"><label>Photos</label>
            <label class="switch" id="use-lead-wrap" hidden><input type="checkbox" name="use_lead_photos" value="yes" checked> Use the photos they sent us (<span id="lead-photo-count">0</span>)</label>
            <input type="file" name="photos" accept="image/*" multiple>
            <span class="hint">Add or paste photos for the ads (up to ${cfg.max_photos}).</span></div>
          <div class="form-row">
            <div class="field"><label>Campaign goal</label><select name="goal">
              <option>More customers walking in</option><option>More phone calls</option><option>More website visits</option><option>More online sales</option><option>More bookings / leads</option><option>Brand awareness</option><option>Grand opening / new business launch</option></select></div>
            <div class="field"><label>Target location</label><input type="text" name="location" id="cb-loc" placeholder="City, state or radius"></div>
          </div>
          <div class="field"><label>Budget <span class="hint" style="display:inline">(optional)</span></label><input type="text" name="budget" placeholder="e.g. $15/day for 2 weeks"></div>
          <button class="btn primary" type="submit" id="gen-btn">✨ Generate ad & campaign with Grok</button>
        </form>
        <div id="camp-list"></div>
      </div>
      <aside class="card status-box"><h3>Campaign status</h3><p class="desc">Every business you've made a campaign for. Click to switch Active / Inactive. Clients see this same status on their dashboard.</p>
        <div id="status-list">${[...byBiz.values()].map(cs => {
          const active = cs.some(c => c.status === 'active');
          const name = cs[0].client_name || cs[0].business_name;
          return `<div class="status-row"><span class="name" title="${esc(name)}">${esc(name)}${cs[0].lead_id ? ' <span class="tag" title="Linked to a client: they see this status">client</span>' : ''}</span>
            <button class="status-toggle pill ${active ? 'active' : 'inactive'}" data-biz="${esc(cs.map(c => c.id).join(','))}" data-on="${active ? 1 : 0}">${active ? 'Active' : 'Inactive'}</button></div>`;
        }).join('') || '<div class="empty" style="padding:14px 0">No campaigns yet.</div>'}</div>
      </aside>
    </div>`;

  // Prefill from a selected client/lead
  const src = $('#src');
  src.onchange = async () => {
    const wrap = $('#use-lead-wrap');
    if (!src.value) { wrap.hidden = true; return; }
    const l = await api('/leads/' + src.value);
    $('#cb-name').value = l.business_name;
    $('#cb-desc').value = [l.description, l.offering_details ? `Offers: ${l.offering_details}` : '', l.is_new_business === 'yes' ? 'This is a brand-new business.' : ''].filter(Boolean).join('\n\n');
    $('#cb-loc').value = l.address || '';
    $('#lead-photo-count').textContent = l.photos.length; wrap.hidden = !l.photos.length;
  };
  if (preselect) src.onchange();

  $('#camp-form').onsubmit = (e) => {
    e.preventDefault();
    busy($('#gen-btn'), async () => {
      const fd = new FormData(e.target);
      if (!src.value || $('#use-lead-wrap').hidden) fd.delete('use_lead_photos');
      const files = fd.getAll('photos').filter(f => f && f.size); fd.delete('photos');
      for (const f of files) { const c = await window.compressImage(f); fd.append('photos', c, c.name); }
      const c = await api('/campaigns', { method: 'POST', form: fd });
      toast(c.error ? 'Saved, but Grok returned an error' : 'Campaign generated!', !!c.error);
      await campaigns();
      $(`[data-camp="${c.id}"]`)?.scrollIntoView({ behavior: 'smooth' });
    });
  };

  $$('[data-biz]').forEach(b => b.onclick = async () => {
    const ids = b.dataset.biz.split(','); const turnOn = b.dataset.on !== '1';
    // Turning on activates the newest campaign; turning off deactivates all of them.
    if (turnOn) await api(`/campaigns/${ids[0]}`, { method: 'PATCH', body: { status: 'active' } });
    else for (const id of ids) await api(`/campaigns/${id}`, { method: 'PATCH', body: { status: 'inactive' } });
    campaigns();
  });

  $('#camp-list').innerHTML = list.map(campaignCard).join('');
  wireCampaignCards(list);
}

function campaignText(c) {
  const r = c.result; if (!r) return '';
  const lines = [`CAMPAIGN: ${r.campaign_name}`, `Objective: ${r.objective} (${r.objective_reason || ''})`, '',
    'AUDIENCE', `Locations: ${(r.audience?.locations || []).join(', ')} ${r.audience?.radius || ''}`, `Age: ${r.audience?.age_min}-${r.audience?.age_max} · Gender: ${r.audience?.genders}`,
    `Interests: ${(r.audience?.interests || []).join(', ')}`, `Behaviors: ${(r.audience?.behaviors || []).join(', ')}`, '',
    `Placements: ${(r.placements || []).join(', ')}`, `Budget: $${r.budget?.daily_suggested_usd}/day for ${r.budget?.duration_days} days. ${r.budget?.notes || ''}`, '',
    'AD SETS', ...(r.ad_sets || []).map(a => `- ${a.name} (${a.budget_share_percent}%): ${a.audience_focus}`), ''];
  (r.ads || []).forEach((a, i) => lines.push(`AD ${i + 1}: ${a.name}`, `Primary text: ${a.primary_text}`, `Headline: ${a.headline}`, `Description: ${a.description}`, `CTA: ${a.call_to_action}`, `Creative: ${a.creative_direction}`, ''));
  if (r.hashtags?.length) lines.push(`Hashtags: ${r.hashtags.join(' ')}`);
  if (r.tips?.length) lines.push('', 'TIPS', ...r.tips.map(t => `- ${t}`));
  return lines.join('\n');
}

function campaignCard(c) {
  const r = c.result;
  return `<div class="card camp-card" data-camp="${c.id}">
    <div class="head"><div><h3>${esc(c.business_name)}</h3><div class="li-sub">Created ${date(c.created_at)}${c.goal ? ' · ' + esc(c.goal) : ''}</div></div>
      <div class="btn-row" style="align-items:center">
        <select class="link-select" data-link="${c.id}" title="Link to a client so they see this campaign and its status on their dashboard">
          <option value="">Not linked to a client</option>${campaignClients.map(cl => `<option value="${cl.id}" ${cl.id === c.lead_id ? 'selected' : ''}>Client: ${esc(cl.business_name)}</option>`).join('')}
        </select>
        <button class="status-toggle pill ${c.status}" data-toggle="${c.id}">${c.status === 'active' ? 'Active' : 'Inactive'}</button>
        <button class="btn sm" data-expand="${c.id}">${r ? 'View' : 'Details'}</button>
      </div></div>
    <div class="camp-body" id="cb-${c.id}" hidden>
      ${c.photos.length ? `<div class="photo-grid" style="margin-top:14px">${c.photos.map(p => `<img src="/api/owner/photos/${p.id}" alt="" loading="lazy">`).join('')}</div>` : ''}
      ${c.error ? `<div class="notice" style="margin-top:14px"><b>Grok error:</b> ${esc(c.error)}</div>` : ''}
      ${r ? `
        <div class="section"><h4>Campaign setup for Meta Ads Manager</h4><dl class="kv">
          <dt>Campaign name</dt><dd>${esc(r.campaign_name)}</dd>
          <dt>Objective</dt><dd><b>${esc(r.objective)}</b>. ${esc(r.objective_reason || '')}</dd>
          <dt>Locations</dt><dd>${esc((r.audience?.locations || []).join(', '))} ${esc(r.audience?.radius || '')}</dd>
          <dt>Age / gender</dt><dd>${esc(r.audience?.age_min)}–${esc(r.audience?.age_max)} · ${esc(r.audience?.genders || 'All')}</dd>
          <dt>Interests</dt><dd>${esc((r.audience?.interests || []).join(', '))}</dd>
          <dt>Behaviors</dt><dd>${esc((r.audience?.behaviors || []).join(', ') || '—')}</dd>
          <dt>Custom audiences</dt><dd>${esc((r.audience?.custom_audience_ideas || []).join('; ') || '—')}</dd>
          <dt>Placements</dt><dd>${esc((r.placements || []).join(', '))}</dd>
          <dt>Budget</dt><dd>$${esc(r.budget?.daily_suggested_usd)}/day for ${esc(r.budget?.duration_days)} days. ${esc(r.budget?.notes || '')}</dd>
          <dt>Ad sets</dt><dd>${(r.ad_sets || []).map(a => `• <b>${esc(a.name)}</b> (${esc(a.budget_share_percent)}%): ${esc(a.audience_focus)}`).join('<br>')}</dd>
        </dl></div>
        <div class="section"><h4>Ads</h4><div class="ad-grid">${(r.ads || []).map((a, i) => `<div class="ad">
          <button class="btn sm copy-btn" data-copyad="${c.id}:${i}">Copy</button>
          <div class="ad-label">${esc(a.name)}</div>
          <div class="ad-label">Primary text</div><div class="ad-text">${esc(a.primary_text)}</div>
          <div class="ad-label">Headline</div><div class="ad-text ad-head">${esc(a.headline)}</div>
          <div class="ad-label">Description</div><div class="ad-text">${esc(a.description)}</div>
          <div class="ad-label">Button</div><div class="ad-text">${esc(a.call_to_action)}</div>
          <div class="ad-label">Creative</div><div class="ad-text" style="color:var(--muted)">${esc(a.creative_direction)}</div>
        </div>`).join('')}</div></div>
        ${r.hashtags?.length ? `<div class="section"><h4>Hashtags</h4><div>${esc(r.hashtags.join(' '))}</div></div>` : ''}
        ${r.tips?.length ? `<div class="section"><h4>Tips</h4><ul style="margin:0;padding-left:18px">${r.tips.map(t => `<li>${esc(t)}</li>`).join('')}</ul></div>` : ''}
      ` : ''}
      <div class="btn-row" style="margin-top:18px">
        ${r ? `<button class="btn dark" data-copyall="${c.id}">Copy everything</button>` : ''}
        <button class="btn" data-regen="${c.id}">↻ Regenerate with Grok</button>
        <a class="btn" href="https://adsmanager.facebook.com/" target="_blank" rel="noopener">Open Meta Ads Manager ↗</a>
        <button class="btn danger-ghost" data-delcamp="${c.id}" style="margin-left:auto">Delete</button>
      </div>
    </div></div>`;
}

function wireCampaignCards(list) {
  const get = (id) => list.find(c => String(c.id) === String(id));
  $$('[data-link]').forEach(sel => sel.onchange = async () => { await api('/campaigns/' + sel.dataset.link, { method: 'PATCH', body: { lead_id: sel.value || null } }); toast(sel.value ? 'Linked: the client will see this campaign' : 'Unlinked'); campaigns(); });
  $$('[data-expand]').forEach(b => b.onclick = () => { const el = $('#cb-' + b.dataset.expand); el.hidden = !el.hidden; b.textContent = el.hidden ? 'View' : 'Hide'; });
  $$('[data-toggle]').forEach(b => b.onclick = async () => { const c = get(b.dataset.toggle); await api('/campaigns/' + c.id, { method: 'PATCH', body: { status: c.status === 'active' ? 'inactive' : 'active' } }); campaigns(); });
  $$('[data-copyad]').forEach(b => b.onclick = async () => {
    const [id, i] = b.dataset.copyad.split(':'); const a = get(id).result.ads[i];
    await navigator.clipboard.writeText(`${a.primary_text}\n\nHeadline: ${a.headline}\nDescription: ${a.description}\nCTA: ${a.call_to_action}`); toast('Ad copied');
  });
  $$('[data-copyall]').forEach(b => b.onclick = async () => { await navigator.clipboard.writeText(campaignText(get(b.dataset.copyall))); toast('Campaign copied'); });
  $$('[data-regen]').forEach(b => b.onclick = () => busy(b, async () => { const c = await api(`/campaigns/${b.dataset.regen}/regenerate`, { method: 'POST' }); toast(c.error ? c.error : 'Regenerated', !!c.error); await campaigns(); const el = $('#cb-' + c.id); if (el) { el.hidden = false; el.scrollIntoView({ behavior: 'smooth' }); } }));
  $$('[data-delcamp]').forEach(b => b.onclick = async () => { const c = get(b.dataset.delcamp); if (await confirmDialog(`Delete this campaign for ${c.business_name}?`, { yes: 'Delete' })) { await api('/campaigns/' + c.id, { method: 'DELETE' }); campaigns(); } });
  $$('.camp-body .photo-grid img').forEach(img => img.onclick = () => lightbox(img.src));
}

// =====================================================================
// SETTINGS
// =====================================================================
async function settings() {
  const s = await api('/settings');
  const v = (k) => esc(s[k] ?? '');
  const sw = (k, label) => `<label class="switch"><input type="checkbox" data-k="${k}" ${s[k] ? 'checked' : ''}> ${label}</label>`;
  const secret = (k, label, ph, hint = '') => `<div class="field"><label>${label} ${s[k] ? `<span class="secret-set">● saved (${esc(s[k])})</span>` : ''}</label>
    <input type="password" data-k="${k}" placeholder="${s[k] ? 'Leave blank to keep current' : esc(ph)}" autocomplete="off">${hint ? `<span class="hint">${hint}</span>` : ''}</div>`;
  const section = (id, title, desc, inner) => `<form class="card" data-section="${id}"><h3>${title}</h3><p class="desc">${desc}</p>${inner}
    <div class="btn-row" style="justify-content:flex-end;margin-top:6px"><button class="btn primary" type="submit">Save</button></div></form>`;

  main.innerHTML = `
    <div class="page-head"><div><h1>Settings</h1><p>Control your account, the public questionnaire, payments, email and Grok.</p></div></div>
    <div class="settings-grid">

      <form class="card" id="account-form"><h3>Owner account</h3><p class="desc">Only this login can access the dashboard. Nobody else can sign up.</p>
        <div class="field"><label>Login email</label><input type="email" name="email" value="${v('owner_email')}" autocomplete="username"></div>
        <div class="field"><label>New password <span class="hint" style="display:inline">(leave blank to keep)</span></label><input type="password" name="new_password" autocomplete="new-password" minlength="10"><span class="hint">At least 10 characters. Changing it logs out all other devices.</span></div>
        <div class="field"><label>Current password (required to save)</label><input type="password" name="current_password" autocomplete="current-password" required></div>
        <div class="btn-row" style="justify-content:space-between"><button class="btn" type="button" id="logout-all">Log out all devices</button><button class="btn primary" type="submit">Update account</button></div>
      </form>

      ${section('brand', 'Branding & public site', 'How your public questionnaire page looks.', `
        <div class="field"><label>Site name</label><input type="text" data-k="site_name" value="${v('site_name')}"></div>
        <div class="field"><label>Tagline (shown under the headline)</label><input type="text" data-k="tagline" value="${v('tagline')}"></div>
        <div class="form-row">
          <div class="field"><label>Accent color</label><input type="color" data-k="accent_color" value="${v('accent_color')}"></div>
          <div class="field"><label>Public website address</label><input type="url" data-k="public_url" value="${v('public_url')}" placeholder="https://advertisingengines.com"><span class="hint">Used for payment links & emails once you're online.</span></div>
        </div>
        <div class="form-row">
          <div class="field"><label>Public contact email</label><input type="email" data-k="public_contact_email" value="${v('public_contact_email')}"></div>
          <div class="field"><label>Public phone</label><input type="text" data-k="public_phone" value="${v('public_phone')}"></div>
        </div>`)}

      ${section('form', 'Questionnaire', 'What people see and must fill in on the public form.', `
        ${sw('accepting_submissions', 'Accepting new submissions')}
        <div class="field"><label>Message when closed</label><input type="text" data-k="closed_message" value="${v('closed_message')}"></div>
        <div class="field"><label>Thank-you message (after submitting)</label><textarea data-k="thank_you_message">${v('thank_you_message')}</textarea></div>
        <div class="field"><label>Service options (one per line) for “What services do you want from us?”</label><textarea data-k="service_options" data-list="1">${esc((s.service_options || []).join('\n'))}</textarea><span class="hint">“Other” is always added automatically.</span></div>
        ${sw('require_photos', 'Require at least one photo')}
        <div class="form-row">
          <div class="field"><label>Max photos per submission</label><input type="number" min="1" max="20" data-k="max_photos" value="${v('max_photos')}"></div>
          <div class="field"><label>Max size per photo (MB)</label><input type="number" min="1" max="25" data-k="max_photo_mb" value="${v('max_photo_mb')}"></div>
        </div>
        ${sw('require_consent', 'Require “agree to be contacted” checkbox')}
        <div class="field"><label>Consent text</label><textarea data-k="consent_text">${v('consent_text')}</textarea></div>
        <div class="field"><label>Spam limit: submissions per hour from one device</label><input type="number" min="1" data-k="submissions_per_hour_per_ip" value="${v('submissions_per_hour_per_ip')}"></div>`)}

      ${section('notify', 'Email notifications', 'Get an email when a new lead comes in, and send confirmations & payment links. Works with any email provider’s SMTP (e.g. Gmail with an App Password, free).', `
        ${sw('notify_new_lead', 'Email me when a new lead arrives')}
        <div class="field"><label>Send lead alerts to</label><input type="email" data-k="notify_email" value="${v('notify_email')}"></div>
        ${sw('send_confirmation_to_submitter', 'Send an automatic “we got it” email to people who submit')}
        <div class="form-row">
          <div class="field"><label>SMTP host</label><input type="text" data-k="smtp_host" value="${v('smtp_host')}" placeholder="smtp.gmail.com"></div>
          <div class="field"><label>SMTP port</label><input type="number" data-k="smtp_port" value="${v('smtp_port')}"></div>
        </div>
        ${sw('smtp_secure', 'Use SSL (port 465)')}
        <div class="form-row">
          <div class="field"><label>SMTP username</label><input type="text" data-k="smtp_user" value="${v('smtp_user')}" autocomplete="off"></div>
          <div class="field"><label>“From” address</label><input type="text" data-k="smtp_from" value="${v('smtp_from')}" placeholder="Advertising Engines &lt;you@…&gt;"></div>
        </div>
        ${secret('smtp_pass', 'SMTP password / app password', '••••••••')}
        <button class="btn" type="button" id="test-email">Send test email</button>`)}

      ${section('pay', 'Payment defaults', 'Defaults used when you set up a client’s subscription. Connect Stripe from the Payments tab.', `
        <div class="form-row">
          <div class="field"><label>Currency</label><select data-k="currency">${['usd', 'cad', 'mxn', 'eur', 'gbp', 'aud'].map(c => `<option value="${c}" ${s.currency === c ? 'selected' : ''}>${c.toUpperCase()}</option>`).join('')}</select></div>
          <div class="field"><label>Default monthly price</label><input type="number" min="0" step="0.01" data-k="default_monthly_price" value="${v('default_monthly_price')}"></div>
        </div>
        <div class="field"><label>Grace period before a manual client shows “Needs to pay” (days)</label><input type="number" min="0" data-k="payment_grace_days" value="${v('payment_grace_days')}"></div>
        <a class="btn" href="#payments">Manage payment processor →</a>`)}

      ${section('ai', 'AI / Grok', 'Grok writes your ads and Meta campaign plans. Get an API key at console.x.ai. xAI bills usage to your own account; this site never buys or upgrades anything.', `
        ${secret('xai_api_key', 'xAI API key', 'xai-…')}
        <div class="field"><label>Grok model</label><input type="text" data-k="xai_model" value="${v('xai_model')}" list="grok-models"><datalist id="grok-models"></datalist><span class="hint">Press “Test connection” to list the models your key can use.</span></div>
        ${sw('grok_send_photos', 'Send business photos to Grok so it can see them (uses a vision-capable model, costs a bit more)')}
        <div class="field"><label>Extra instructions for every campaign</label><textarea data-k="grok_extra_instructions" placeholder="e.g. Always write a Spanish version of each ad. Keep a friendly, local tone.">${v('grok_extra_instructions')}</textarea></div>
        <button class="btn" type="button" id="test-grok">Test connection</button>`)}

      ${section('portal', 'Client dashboards', `Accepted clients can log in at <code>${esc(s.portal_login_url)}</code> to see their business, ads status and stats. Invite each client from their page in the Clients tab.`, `
        ${sw('portal_enabled', 'Client dashboards are turned on')}
        <div class="field"><label>Welcome message clients see</label><textarea data-k="portal_welcome">${v('portal_welcome')}</textarea></div>
        ${sw('portal_show_ad_copy', 'Show clients the ad text you made for them')}
        ${sw('portal_show_payments', 'Show clients their plan, payments and pay link')}
        <div class="field"><label>Invite links expire after (days)</label><input type="number" min="1" max="60" data-k="portal_invite_days" value="${v('portal_invite_days')}"></div>`)}

      ${section('security', 'Security', 'Keep your dashboard safe.', `
        <div class="field"><label>Stay logged in for (hours)</label><input type="number" min="1" max="720" data-k="session_hours" value="${v('session_hours')}"></div>
        <p class="desc" style="margin:0">Login attempts are limited to 8 per 15 minutes, passwords are stored encrypted (scrypt), and uploaded photos are only visible when you're logged in.</p>`)}

      <div class="card"><h3>Data & backups</h3><p class="desc">Download your data any time.</p>
        <div class="btn-row"><a class="btn" href="/api/owner/export/leads.csv">Download leads (CSV)</a><a class="btn" href="/api/owner/export/backup.json">Full backup (JSON)</a></div>
      </div>
    </div>`;

  $$('form[data-section]').forEach(f => f.onsubmit = (e) => {
    e.preventDefault();
    const body = {};
    $$('[data-k]', f).forEach(el => {
      const k = el.dataset.k;
      if (el.type === 'checkbox') body[k] = el.checked;
      else if (el.dataset.list) body[k] = el.value.split('\n').map(x => x.trim()).filter(Boolean);
      else if (el.type === 'password') { if (el.value) body[k] = el.value; }
      else body[k] = el.value;
    });
    busy(f.querySelector('[type=submit]'), async () => { await api('/settings', { method: 'PUT', body }); toast('Settings saved'); settings(); });
  });
  $('#account-form').onsubmit = (e) => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(e.target));
    busy(e.target.querySelector('[type=submit]'), async () => { await api('/settings/account', { method: 'POST', body: fd }); toast('Account updated'); settings(); });
  };
  $('#logout-all').onclick = async () => { if (await confirmDialog('Log out of every device, including this one?', { yes: 'Log out all' })) { await api('/settings/logout-all', { method: 'POST' }); location.href = '/login'; } };
  $('#test-email').onclick = (e) => busy(e.currentTarget, async () => { await api('/settings/test-email', { method: 'POST' }); toast('Test email sent! Check your inbox.'); });
  $('#test-grok').onclick = (e) => busy(e.currentTarget, async () => {
    const r = await api('/settings/test-grok', { method: 'POST' });
    $('#grok-models').innerHTML = r.models.map(m => `<option value="${esc(m)}">`).join('');
    toast(`Grok connected ✓ ${r.models.length} models available`);
  });
}

route();
})();
