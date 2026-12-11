(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const form = $('#intake');
  const steps = ['1', '2', '3', '4', '5'];
  let idx = 0;
  let cfg = { max_photos: 8, max_photo_mb: 8, require_photos: false, service_options: [], require_consent: true };
  const photos = []; // File objects

  $('#year').textContent = new Date().getFullYear();

  const showError = (msg) => { const e = $('#error'); e.textContent = msg || ''; e.classList.toggle('show', !!msg); };

  function render() {
    $$('.step').forEach(s => s.classList.toggle('active', s.dataset.step === steps[idx]));
    $('#progress').innerHTML = steps.map((_, i) => `<span class="${i <= idx ? 'done' : ''}"></span>`).join('');
    $('#back').style.visibility = idx === 0 ? 'hidden' : 'visible';
    $('#next').textContent = idx === steps.length - 1 ? 'Submit' : 'Next →';
    showError('');
    const first = $('.step.active input:not([type=hidden]):not([type=radio]):not([type=checkbox]), .step.active textarea');
    if (first && window.innerWidth > 700) setTimeout(() => first.focus(), 50);
  }

  function validate(step) {
    const v = (n) => (form.elements[n]?.value || '').trim();
    if (step === '1' && !v('business_name')) return 'Please enter your business name.';
    if (step === '2') {
      if (!v('description')) return 'Please describe your business.';
      if (!form.querySelector('input[name=offering_type]:checked')) return 'Please choose services, goods, or both.';
    }
    if (step === '3' && cfg.require_photos && !photos.length) return 'Please add at least one photo of your business.';
    if (step === '4' && !$$('input[name=services_wanted]:checked').length && !v('services_other')) return 'Please choose at least one service.';
    if (step === '5') {
      if (!v('contact_name')) return 'Please enter your name.';
      if (!v('contact_business_name')) return 'Please enter your business name.';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v('email'))) return 'Please enter a valid email address.';
      if (v('phone') && !/^[0-9+()\-.\s]{7,20}$/.test(v('phone'))) return 'Please enter a valid phone number, or leave it blank.';
      if (cfg.require_consent && !$('#consent').checked) return 'Please check the box to agree to be contacted.';
    }
    return '';
  }

  $('#next').addEventListener('click', async () => {
    const err = validate(steps[idx]);
    if (err) return showError(err);
    if (steps[idx] === '1' && !form.elements.contact_business_name.value) form.elements.contact_business_name.value = form.elements.business_name.value.trim();
    if (idx < steps.length - 1) { idx++; render(); window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
    await submit();
  });
  $('#back').addEventListener('click', () => { if (idx > 0) { idx--; render(); } });
  form.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.type !== 'checkbox') { e.preventDefault(); $('#next').click(); }
  });

  async function submit() {
    const btn = $('#next');
    btn.disabled = true; btn.textContent = 'Sending…';
    const fd = new FormData(form);
    fd.delete('photos');
    btn.textContent = photos.length ? 'Preparing photos…' : 'Sending…';
    for (const f of photos) { const c = await window.compressImage(f); fd.append('photos', c, c.name); }
    btn.textContent = 'Sending…';
    try {
      const r = await fetch('/api/public/submit', { method: 'POST', body: fd });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || 'Something went wrong. Please try again.');
      $('#thanks-text').textContent = data.message || cfg.thank_you_message;
      $$('.step').forEach(s => s.classList.toggle('active', s.dataset.step === 'done'));
      $('#actions').style.display = 'none';
      $('#progress').innerHTML = steps.map(() => '<span class="done"></span>').join('');
      showError('');
    } catch (e) {
      showError(e.message);
    } finally {
      btn.disabled = false; btn.textContent = 'Submit';
    }
  }

  // ---- photos ----
  const input = $('#photo-input'); const dz = $('#dropzone');
  dz.addEventListener('click', () => input.click());
  dz.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
  input.addEventListener('change', () => { addFiles(input.files); input.value = ''; });
  ['dragenter', 'dragover'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.remove('drag'); }));
  dz.addEventListener('drop', e => addFiles(e.dataTransfer.files));

  function addFiles(list) {
    showError('');
    for (const f of list) {
      if (!f.type.startsWith('image/')) { showError(`"${f.name}" is not an image.`); continue; }
      if (f.size > cfg.max_photo_mb * 1024 * 1024) { showError(`"${f.name}" is larger than ${cfg.max_photo_mb} MB.`); continue; }
      if (photos.length >= cfg.max_photos) { showError(`You can add up to ${cfg.max_photos} photos.`); break; }
      photos.push(f);
    }
    drawThumbs();
  }
  function drawThumbs() {
    const t = $('#thumbs'); t.innerHTML = '';
    photos.forEach((f, i) => {
      const d = document.createElement('div'); d.className = 'thumb';
      const img = document.createElement('img'); img.alt = f.name; img.src = URL.createObjectURL(f); img.onload = () => URL.revokeObjectURL(img.src);
      const b = document.createElement('button'); b.type = 'button'; b.setAttribute('aria-label', 'Remove photo'); b.textContent = '×';
      b.onclick = () => { photos.splice(i, 1); drawThumbs(); };
      d.append(img, b); t.append(d);
    });
  }

  // ---- config ----
  fetch('/api/public/config').then(r => r.json()).then(c => {
    cfg = c;
    document.documentElement.style.setProperty('--accent', c.accent_color);
    document.title = c.site_name;
    $$('[data-site-name]').forEach(e => e.textContent = c.site_name);
    $('[data-tagline]').textContent = c.tagline;
    $('#photo-hint').textContent = `JPG, PNG, WEBP or HEIC · up to ${c.max_photos} photos, ${c.max_photo_mb} MB each${c.require_photos ? ' · at least 1 required' : ' · optional'}`;
    const opts = $('#service-options');
    opts.innerHTML = '';
    [...c.service_options, 'Other'].forEach(o => {
      const l = document.createElement('label'); l.className = 'choice';
      const i = document.createElement('input'); i.type = 'checkbox'; i.name = 'services_wanted'; i.value = o;
      const s = document.createElement('span'); s.textContent = o;
      l.append(i, s); opts.append(l);
    });
    $('#consent-text').textContent = c.consent_text;
    $('#consent-wrap').style.display = c.require_consent ? '' : 'none';
    const contact = [c.public_contact_email, c.public_phone].filter(Boolean);
    $('#footer-contact').textContent = contact.length ? 'Questions? ' + contact.join(' · ') : '';
    if (!c.accepting_submissions) {
      $('#closed-text').textContent = c.closed_message;
      $$('.step').forEach(s => s.classList.toggle('active', s.dataset.step === 'closed'));
      $('#actions').style.display = 'none'; $('#progress').style.display = 'none';
    }
  }).catch(() => {});

  render();
})();
