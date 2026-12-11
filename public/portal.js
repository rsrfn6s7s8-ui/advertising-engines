(() => {
'use strict';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let currency = 'usd';
const money = (c, cur = currency) => new Intl.NumberFormat(undefined, { style: 'currency', currency: (cur || 'usd').toUpperCase() }).format((c || 0) / 100);
const num = (n) => new Intl.NumberFormat().format(n || 0);
const date = (s) => s ? new Date(s.length <= 10 ? s + 'T12:00:00' : s.replace(' ', 'T') + 'Z').toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '—';
const billLabel = { active: 'Active', pending: 'Awaiting payment', past_due: 'Payment due', cancelled: 'Cancelled', not_setup: 'Not set up yet' };
const offeringLabel = { services: 'Services', goods: 'Goods / products', both: 'Services & goods' };
function toast(msg, err) { const t = $('#toast'); t.textContent = msg; t.className = 'toast' + (err ? ' err' : ''); t.hidden = false; setTimeout(() => t.hidden = true, 3000); }

$('#logout').onclick = async () => { await fetch('/api/portal/logout', { method: 'POST' }); location.href = '/portal/login'; };
$('#lightbox').onclick = () => $('#lightbox').hidden = true;

async function load() {
  const r = await fetch('/api/portal/me');
  if (r.status === 401) { location.href = '/portal/login'; return; }
  const d = await r.json();
  const b = d.business, t = d.stat_totals;
  currency = d.billing?.currency || 'usd';
  document.documentElement.style.setProperty('--accent', d.site.accent_color);
  document.title = `${b.business_name} — ${d.site.name}`;
  $('#site-name').textContent = d.site.name;
  $('#biz-name').innerHTML = `<b style="color:#fff">${esc(b.business_name)}</b><br>${esc(b.contact_name)}`;

  // Chart: up to 8 most recent stat periods, oldest → newest
  const chartRows = d.stats.slice(0, 8).reverse();
  const maxClicks = Math.max(1, ...chartRows.map(s => s.clicks));
  const activeCount = d.campaigns.filter(c => c.status === 'active').length;

  $('#main').innerHTML = `
    <div class="page-head" style="margin-bottom:16px"><div><h1>Hi ${esc(b.contact_name.split(' ')[0])} 👋</h1><p>${esc(d.site.welcome)}</p></div></div>

    <div class="card hero-status">
      <div class="light ${d.ads_active ? 'on' : 'off'}"><span></span></div>
      <div style="flex:1;min-width:200px"><div class="label" style="color:var(--muted);font-size:.8rem;font-weight:700;text-transform:uppercase;letter-spacing:.06em">Your ads</div>
        <h2>${d.ads_active ? 'Active: your ads are running' : 'Inactive: no ads running right now'}</h2>
        <p>${d.campaigns.length ? `${activeCount} of ${d.campaigns.length} campaign${d.campaigns.length === 1 ? '' : 's'} active` : 'We\'ll let you know as soon as your first campaign goes live.'}</p></div>
      <span class="pill ${d.ads_active ? 'active' : 'inactive'}" style="font-size:.9rem;padding:6px 14px">${d.ads_active ? 'Active' : 'Inactive'}</span>
    </div>

    <h3 class="section-title">Ad performance</h3>
    ${d.stats.length ? `
      <div class="grid stats">
        <div class="card stat"><div class="label">People reached</div><div class="value">${num(t.reach)}</div><div class="foot">${num(t.impressions)} impressions</div></div>
        <div class="card stat"><div class="label">Clicks</div><div class="value">${num(t.clicks)}</div><div class="foot">${t.ctr.toFixed(2)}% click-through rate</div></div>
        <div class="card stat"><div class="label">Results</div><div class="value">${num(t.results)}</div><div class="foot">${t.results ? money(t.cost_per_result_cents) + ' per result' : 'calls, messages, leads…'}</div></div>
        <div class="card stat"><div class="label">Ad spend</div><div class="value">${money(t.spend_cents)}</div><div class="foot">${t.clicks ? money(t.cpc_cents) + ' per click' : ''}</div></div>
      </div>
      <div class="grid two">
        <div class="card"><h3>Clicks by period</h3>
          <div class="bars">${chartRows.map(s => `<div class="bar" title="${esc(s.period_label || date(s.start_date))}: ${num(s.clicks)} clicks"><small>${num(s.clicks)}</small><i style="height:${Math.max(3, (s.clicks / maxClicks) * 100)}%"></i><small>${esc(s.period_label || date(s.start_date))}</small></div>`).join('')}</div>
        </div>
        <div class="card"><h3>History</h3><div class="table-wrap"><table>
          <thead><tr><th>Period</th><th class="num">Reach</th><th class="num">Clicks</th><th class="num">Results</th><th class="num">Spend</th></tr></thead>
          <tbody>${d.stats.map(s => `<tr><td>${esc(s.period_label || '')}<div class="li-sub">${s.start_date ? date(s.start_date) + (s.end_date ? ' – ' + date(s.end_date) : '') : ''}</div>${s.notes ? `<div class="li-sub" style="white-space:normal">${esc(s.notes)}</div>` : ''}</td>
            <td class="num">${num(s.reach)}</td><td class="num">${num(s.clicks)}</td><td class="num">${num(s.results)} <span class="li-sub">${esc(s.result_label || '')}</span></td><td class="num">${money(s.spend_cents)}</td></tr>`).join('')}</tbody>
        </table></div></div>
      </div>` : '<div class="card empty">Your ad results will show up here once your campaign is running.</div>'}

    ${d.campaigns.length ? `<h3 class="section-title">Your campaigns</h3>
      ${d.campaigns.map(c => `<div class="card" style="margin-bottom:12px">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap"><div><h3 style="margin:0">${esc(c.name)}</h3><div class="li-sub">Started ${date(c.created_at)}${c.objective ? ' · Goal: ' + esc(c.objective) : ''}</div></div>
        <span class="pill ${c.status}">${c.status === 'active' ? 'Active' : 'Inactive'}</span></div>
        ${c.ads.length ? `<div class="ad-grid" style="margin-top:14px">${c.ads.map(a => `<div class="ad"><div class="ad-text">${esc(a.primary_text)}</div><div class="ad-label">Headline</div><div class="ad-text ad-head">${esc(a.headline)}</div><div class="ad-label">Button</div><div class="ad-text">${esc(a.call_to_action)}</div></div>`).join('')}</div>` : ''}
      </div>`).join('')}` : ''}

    <div class="grid two" style="margin-top:26px">
      <div class="card"><h3>Your business</h3><p class="desc">The information you gave us. Need to change something? Contact us.</p>
        <dl class="kv">
          <dt>Business name</dt><dd>${esc(b.business_name)}</dd>
          <dt>Description</dt><dd>${esc(b.description) || '—'}</dd>
          <dt>Address</dt><dd>${esc(b.address) || '—'}</dd>
          <dt>New business?</dt><dd>${b.is_new_business === 'yes' ? 'Yes' : b.is_new_business === 'no' ? 'No, established' : '—'}</dd>
          <dt>Offers</dt><dd>${esc(offeringLabel[b.offering_type] || '—')}</dd>
          <dt>Services / goods</dt><dd>${esc(b.offering_details) || '—'}</dd>
          <dt>Services from us</dt><dd>${esc([...b.services_wanted, b.services_other].filter(Boolean).join(', ')) || '—'}</dd>
          <dt>Contact</dt><dd>${esc(b.contact_name)}<br>${esc(b.email)}${b.phone ? '<br>' + esc(b.phone) : ''}</dd>
          <dt>Client since</dt><dd>${date(b.client_since)}</dd>
        </dl>
        ${d.photos.length ? `<div class="section"><h4>Photos</h4><div class="photo-grid">${d.photos.map(p => `<img src="/api/portal/photos/${p.id}" alt="" loading="lazy">`).join('')}</div></div>` : ''}
      </div>
      <div class="grid" style="gap:16px;align-content:start">
        ${d.billing ? `<div class="card"><h3>Your plan</h3>
          <dl class="kv" style="grid-template-columns:130px 1fr">
            <dt>Status</dt><dd><span class="pill ${esc(d.billing.status)}">${esc(billLabel[d.billing.status] || d.billing.status)}</span></dd>
            <dt>Monthly</dt><dd>${d.billing.monthly_amount_cents ? money(d.billing.monthly_amount_cents) : '—'}</dd>
            <dt>Next payment</dt><dd>${d.billing.status === 'cancelled' ? '—' : date(d.billing.next_due_date)}</dd>
            <dt>Total paid</dt><dd>${money(d.billing.total_paid_cents)}</dd>
          </dl>
          ${d.billing.pay_url ? `<a class="btn primary" style="margin-top:14px;width:100%" href="${esc(d.billing.pay_url)}" rel="noopener">Start my subscription →</a>` : ''}
          ${d.billing.payments.length ? `<div class="section"><h4>Payment history</h4><div class="list">${d.billing.payments.map(p => `<div class="list-item" style="cursor:default"><div class="li-main"><div class="li-sub" style="color:var(--ink)">${date(p.paid_at)}</div></div><b>${money(p.amount_cents, p.currency)}</b></div>`).join('')}</div></div>` : ''}
        </div>` : ''}
        <div class="card"><h3>Contact us</h3><p class="desc" style="margin:0">${[d.site.contact_email && `<a href="mailto:${esc(d.site.contact_email)}">${esc(d.site.contact_email)}</a>`, d.site.phone && `<a href="tel:${esc(d.site.phone)}">${esc(d.site.phone)}</a>`].filter(Boolean).join('<br>') || 'Reply to any of our emails and we\'ll get right back to you.'}</p></div>
        <form class="card" id="pw-form"><h3>Change password</h3>
          <div class="field"><label>Current password</label><input type="password" name="current_password" autocomplete="current-password" required></div>
          <div class="field"><label>New password</label><input type="password" name="new_password" minlength="8" autocomplete="new-password" required></div>
          <button class="btn" type="submit">Update password</button>
        </form>
      </div>
    </div>`;

  $$('.photo-grid img').forEach(img => img.onclick = () => { $('#lightbox img').src = img.src; $('#lightbox').hidden = false; });
  $('#pw-form').onsubmit = async (e) => {
    e.preventDefault();
    const r = await fetch('/api/portal/password', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-AE': '1' }, body: JSON.stringify(Object.fromEntries(new FormData(e.target))) });
    const res = await r.json().catch(() => ({}));
    if (r.ok) { toast('Password updated'); e.target.reset(); } else toast(res.error || 'Could not update password', true);
  };
}
load().catch(() => { $('#main').innerHTML = '<div class="notice">Could not load your dashboard. Please refresh the page.</div>'; });
})();
