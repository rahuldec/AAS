'use strict';
/* AAS Ayurveda ERP — single-page app. No build step, no framework.
   Every server call goes through api(op, args) → POST /api/main.
   CSP forbids inline scripts/styles: bind events in JS, style with classes. */

// ---------- helpers ----------
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const localDT = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const dayRange = day => ({ from: new Date(day + 'T00:00:00').toISOString(), to: new Date(day + 'T23:59:59.999').toISOString() });
const ymd = v => (v ? String(v).slice(0, 10) : '');
const fmtDate = v => (v ? new Date(String(v).length === 10 ? v + 'T00:00:00' : v).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '');
const fmtTime = v => (v ? new Date(v).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : '');
const fmtDT = v => (v ? `${fmtDate(v)} ${fmtTime(v)}` : '');
const fullName = p => `${p.first_name || ''} ${p.last_name || ''}`.trim() || 'Unnamed patient';
// wa.me needs the number with country code; bare 10-digit numbers are Indian.
const waLink = (phone, text) => { const d = String(phone).replace(/\D/g, ''); return `https://wa.me/${d.length === 10 ? '91' + d : d}?text=${encodeURIComponent(text)}`; };
// Join the bits that exist, so a missing phone doesn't leave a dangling ' · '.
const dots = (...xs) => xs.filter(x => x != null && String(x).trim() !== '').join(' · ');
const badge = s => `<span class="badge b-${esc(s)}">${esc(String(s).replace('_', ' '))}</span>`;
function age(dob) {
  if (!dob) return '';
  const b = new Date(ymd(dob) + 'T00:00:00'), n = new Date();
  let a = n.getFullYear() - b.getFullYear();
  if (n < new Date(n.getFullYear(), b.getMonth(), b.getDate())) a--;
  return a + 'y';
}

let ME = null;
// Doctors have full admin access (clinic decision), same as the server.
const can = (...roles) => ME && (['admin', 'doctor'].includes(ME.role) || roles.includes(ME.role));

async function api(op, args = {}) {
  const r = await fetch('/api/main', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op, args }) });
  const data = await r.json().catch(() => ({ error: 'Server error (' + r.status + ')' }));
  if (!r.ok) throw Object.assign(new Error(data.error || 'Error'), { status: r.status });
  return data;
}

function toast(msg, bad) {
  const el = document.createElement('div');
  el.textContent = msg;
  if (bad) el.className = 'bad';
  $('#toast').append(el);
  setTimeout(() => el.remove(), bad ? 6000 : 3000);
}

function field(name, label, type = 'text', o = {}) {
  const v = o.value ?? '';
  const req = o.required ? ' required' : '';
  const extra = `${o.step ? ` step="${o.step}"` : ''}${o.min != null ? ` min="${o.min}"` : ''}${o.auto ? ` autocomplete="${o.auto}"` : ''}${o.disabled ? ' disabled' : ''}`;
  if (type === 'checkbox')
    return `<label class="check${o.full ? ' full' : ''}"><input type="checkbox" name="${name}"${v ? ' checked' : ''}${req}${extra}> <span>${esc(label)}</span></label>`;
  let input;
  if (type === 'select')
    input = `<select name="${name}"${req}${extra}>${(o.options || []).map(op => {
      const [val, lab] = Array.isArray(op) ? op : [op, op || '—'];
      return `<option value="${esc(val)}"${String(val) === String(v) ? ' selected' : ''}>${esc(lab)}</option>`;
    }).join('')}</select>`;
  else if (type === 'textarea')
    input = `<textarea name="${name}" rows="${o.rows || 2}"${req}${extra} placeholder="${esc(o.placeholder || '')}">${esc(v)}</textarea>`;
  else input = `<input type="${type}" name="${name}" value="${esc(v)}"${req}${extra} placeholder="${esc(o.placeholder || '')}">`;
  return `<label class="fld${o.full ? ' full' : ''}"><span>${esc(label)}${o.required ? ' *' : ''}</span>${input}</label>`;
}

function formData(form) {
  const o = {};
  for (const el of form.elements) {
    if (!el.name) continue;
    o[el.name] = el.type === 'checkbox' ? el.checked : el.value;
  }
  return o;
}

function bindSubmit(form, fn) {
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const btns = $$('button', form);
    btns.forEach(b => (b.disabled = true));
    let box = $('.form-error', form);
    if (box) box.remove();
    try { await fn(formData(form), e.submitter); }
    catch (err) {
      box = Object.assign(document.createElement('div'), { className: 'form-error', role: 'alert', textContent: err.message });
      const actions = $$('.actions', form).pop();
      actions ? actions.before(box) : form.append(box);
    }
    finally { btns.forEach(b => (b.disabled = false)); }
  });
}

// Run an async click action with error toast; returns a handler.
const act = fn => async e => {
  const b = e.currentTarget; b.disabled = true;
  try { await fn(e); } catch (err) { toast(err.message, true); } finally { b.disabled = false; }
};

function table(headers, rows, empty = 'Nothing here yet.') {
  if (!rows.length) return `<div class="card empty">${esc(empty)}</div>`;
  return `<div class="tbl-wrap card"><table><thead><tr>${headers.map(h => `<th${h.endsWith('₹') ? ' class="num"' : ''}>${esc(h)}</th>`).join('')}</tr></thead>
    <tbody>${rows.join('')}</tbody></table></div>`;
}

function modal(title, body, onSubmit, submitLabel = 'Save') {
  const d = document.createElement('dialog');
  d.innerHTML = `<form><h3>${esc(title)}</h3>${body}<div class="actions"><button type="button" data-close>Cancel</button><button class="primary">${esc(submitLabel)}</button></div></form>`;
  document.body.append(d);
  d.addEventListener('close', () => d.remove());
  $('[data-close]', d).onclick = () => d.close();
  bindSubmit($('form', d), async data => { await onSubmit(data); d.close(); });
  d.showModal();
  return d;
}

function tabs(container, list, initial) {
  container.innerHTML = `<div class="tabs">${list.map(([k, l]) => `<button type="button" data-k="${k}">${esc(l)}</button>`).join('')}</div><div class="tab-body"></div>`;
  const body = $('.tab-body', container);
  const show = async k => {
    $$('.tabs button', container).forEach(b => b.classList.toggle('on', b.dataset.k === k));
    body.innerHTML = SKELETON;
    try { await list.find(t => t[0] === k)[2](body); } catch (e) { body.innerHTML = `<div class="error">${esc(e.message)}</div>`; }
  };
  $$('.tabs button', container).forEach(b => (b.onclick = () => show(b.dataset.k)));
  show(initial || list[0][0]);
}

// Search-as-you-type patient chooser. Calls onPick(patient).
function patientPicker(box, onPick, preset) {
  box.classList.add('pp');
  box.innerHTML = `<input type="search" placeholder="Search name, phone or AAS ID…" aria-label="Search patient by name, phone or AAS ID" autocomplete="off"><div class="pp-res" aria-live="polite"></div><div class="pp-sel"></div>`;
  const q = $('input', box), res = $('.pp-res', box), sel = $('.pp-sel', box);
  let timer, rows = [];
  const pick = p => {
    q.hidden = true; res.innerHTML = '';
    sel.innerHTML = `<span class="chip"><b>${esc(fullName(p))}</b> <span class="muted">${esc(dots(p.patient_code, p.phone))}</span><button type="button" class="sm">Change</button></span>`;
    $('button', sel).onclick = () => { sel.innerHTML = ''; q.hidden = false; q.value = ''; q.focus(); onPick(null); };
    onPick(p);
  };
  q.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (!q.value.trim()) { res.innerHTML = ''; return; }
      rows = await api('patients.search', { q: q.value });
      res.innerHTML = rows.length
        ? rows.map((r, i) => `<button type="button" data-i="${i}"><b>${esc(fullName(r))}</b> <span class="muted">${esc(dots(r.patient_code, r.phone))}</span></button>`).join('')
        : '<div class="empty">No patient found</div>';
      $$('button', res).forEach(b => (b.onclick = () => pick(rows[b.dataset.i])));
    }, 250);
  });
  if (preset) pick(preset);
}

// ---------- boot, shell, router ----------
// Lucide-style stroke icons (24px grid), decorative: the link text names them.
const svg = (d, size = 20) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICON = {
  dashboard: '<rect width="7" height="9" x="3" y="3" rx="1"/><rect width="7" height="5" x="14" y="3" rx="1"/><rect width="7" height="9" x="14" y="12" rx="1"/><rect width="7" height="5" x="3" y="16" rx="1"/>',
  patients: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  appointments: '<rect width="18" height="18" x="3" y="4" rx="2"/><path d="M16 2v4M8 2v4M3 10h18M8 14h.01M12 14h.01M16 14h.01M8 18h.01M12 18h.01"/>',
  opd: '<path d="M4.8 2.3A.3.3 0 1 0 5 2H4a2 2 0 0 0-2 2v5a6 6 0 0 0 6 6 6 6 0 0 0 6-6V4a2 2 0 0 0-2-2h-1a.2.2 0 1 0 .3.3"/><path d="M8 15v1a6 6 0 0 0 6 6 6 6 0 0 0 6-6v-4"/><circle cx="20" cy="10" r="2"/>',
  admin: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  userPlus: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/>',
  repeat: '<path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
  therapy: '<path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z"/><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"/>',
};
const NAV = [
  ['dashboard', 'Today', null],
  ['patients', 'Patients', ['receptionist', 'doctor']],
  ['appointments', 'Appointments', ['receptionist', 'doctor']],
  ['therapy', 'Therapy', ['receptionist', 'doctor', 'therapist']],
  ['opd', 'OPD', ['doctor']],
  ['admin', 'Admin', 'admin-only'],
];
const SKELETON = '<div aria-busy="true" aria-label="Loading"><div class="skeleton h"></div><div class="skeleton"></div><div class="skeleton w"></div><div class="skeleton"></div></div>';
const LOGO = '<img src="/img/logo.png" alt="Aas Ayurveda — healing with panchkarma" width="720" height="247">';

async function boot() {
  try { ME = await api('auth.me'); } catch { ME = null; }
  if (!ME) {
    const { needsSetup } = await api('setup.status');
    return needsSetup ? setupView() : loginView();
  }
  $('#app').innerHTML = `<button type="button" class="skip">Skip to main content</button><div class="shell">
    <aside class="side no-print">
      <a class="brand" href="#/dashboard">${LOGO}</a>
      <nav class="nav" aria-label="Main">${NAV.filter(n => !n[2] || (n[2] === 'admin-only' ? ME.role === 'admin' : can(...n[2]))).map(([k, l]) => `<a href="#/${k}" data-k="${k}">${svg(ICON[k])}<span>${esc(l)}</span></a>`).join('')}</nav>
      <div class="me"><a href="#/account" title="My account">${esc(ME.name)}</a><span class="role">${esc(ME.role)}</span><button type="button" id="logout">Log out</button></div>
    </aside>
    <main id="view" tabindex="-1"></main></div>`;
  $('.skip').onclick = () => $('#view').focus();
  $('#logout').onclick = async () => { await api('auth.logout'); ME = null; location.hash = ''; boot(); };
  route(true);
}

window.addEventListener('hashchange', () => ME && route());

async function route(initial) {
  const [path, qs] = location.hash.replace(/^#\/?/, '').split('?');
  const [name, id] = path.split('/');
  const params = Object.fromEntries(new URLSearchParams(qs || ''));
  const view = $('#view');
  const fn = ROUTES[name] || ROUTES.dashboard;
  const current = ROUTES[name] ? (ROUTE_NAV[name] || name) : 'dashboard';
  $$('.nav a').forEach(a => (a.dataset.k === current ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
  view.innerHTML = SKELETON;
  window.scrollTo(0, 0);
  // Move focus to the new page so keyboard and screen-reader users land on it.
  if (!initial) view.focus({ preventScroll: true });
  try { await fn(view, id && decodeURIComponent(id), params); document.title = `${$('h1', view)?.textContent || 'AAS'} · AAS Ayurveda`; }
  catch (e) {
    if (e.status === 401) return boot();
    view.innerHTML = `<div class="error">${esc(e.message)}</div>`;
  }
}

function loginView() {
  $('#app').innerHTML = `<main class="auth"><div class="logo">${LOGO}</div>
    <form class="card"><h1>Member login</h1>
      <div class="grid">${field('username', 'Username', 'text', { required: true, full: true, auto: 'username' })}${field('password', 'Password', 'password', { required: true, full: true, auto: 'current-password' })}</div>
      <div class="actions"><button class="primary">Log in</button></div></form></main>`;
  bindSubmit($('form'), async d => { await api('auth.login', d); boot(); });
}

function setupView() {
  $('#app').innerHTML = `<main class="auth"><div class="logo">${LOGO}</div>
    <form class="card"><h1>Create admin login</h1><p class="muted small">First-time setup. This screen disappears once done.</p>
      <div class="grid">
        ${field('username', 'Username', 'text', { required: true, full: true, auto: 'username' })}
        ${field('password', 'Password', 'password', { required: true, full: true, auto: 'new-password' })}
      </div><div class="actions"><button class="primary">Create</button></div></form></main>`;
  bindSubmit($('form'), async d => {
    await api('setup.init', d);
    await api('auth.login', { username: d.username, password: d.password });
    boot();
  });
}

// ---------- dashboard ----------
async function dashboard(view, _id, params = {}) {
  const staffSide = can('receptionist', 'doctor');
  const tmr = ymd(localDT(new Date(Date.now() + 864e5)));
  // All in parallel: the page waits for the slowest call, not the sum.
  const [d, fups, appts, therAll, rem] = await Promise.all([
    api('dashboard', dayRange(today())),
    staffSide ? api('followups', { today: today() }) : [],
    staffSide ? api('appointments.list', dayRange(today())) : [],
    api('therapy.list', dayRange(today())),
    staffSide ? api('reminders', dayRange(tmr)) : [],
  ]);
  const ther = therAll.filter(x => x.status !== 'cancelled');
  const now = Date.now();
  const nextAt = list => { const x = list.find(i => new Date(i.starts_at) >= now && !['done', 'cancelled', 'no_show', 'missed'].includes(i.status)); return x ? `Next at ${fmtTime(x.starts_at)}` : ''; };
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  // tone: '' neutral, 'warn' needs attention (only when n > 0)
  const t = (n, label, href, icon, hint, warn) => `<a class="stat${warn && n > 0 ? ' warn' : ''}" href="${href}">
      <div class="stat-l">${svg(icon, 16)}<span>${esc(label)}</span></div>
      <div class="n">${esc(n)}</div>${hint ? `<div class="h">${esc(hint)}</div>` : ''}</a>`;
  const done = appts.filter(a => a.status === 'done').length;
  const dueNow = fups.filter(f => f.days <= 0).length, dueSoon = fups.length - dueNow;
  const tiles = [];
  if (staffSide) tiles.push(
    t(d.appointments, 'Appointments', '#/appointments', ICON.appointments, nextAt(appts) || (d.appointments ? `${done} done` : 'None booked yet')),
    t(d.waiting, 'Waiting', can('doctor') ? '#/opd' : '#/appointments', ICON.clock, d.waiting ? 'Yet to be seen' : 'No one waiting', true),
    t(d.new_patients, 'New patients', '#/patients', ICON.userPlus, 'Registered today'),
    t(dueNow, 'Follow-ups due', '#/dashboard?focus=followups', ICON.repeat, dueSoon ? `${plural(dueSoon, 'more')} this week` : dueNow ? 'Overdue or due today' : 'All caught up', true));
  tiles.push(t(ther.length, ME.role === 'therapist' ? 'My therapies' : 'Therapies', '#/therapy', ICON.therapy, nextAt(ther) || (ther.length ? 'All done for today' : 'None scheduled')));
  if (staffSide) tiles.push(t(rem.length, 'Reminders', '#/dashboard?focus=reminders', ICON.bell, rem.length ? 'For tomorrow · WhatsApp' : 'None for tomorrow'));
  const quick = [
    staffSide && '<a class="btn primary" href="#/patient-new">Register patient</a>',
    staffSide && '<a class="btn" href="#/appointments?book=1">Book appointment</a>',
    can('doctor') && '<a class="btn" href="#/opd">Open OPD workspace</a>',
  ].filter(Boolean).join('');
  view.innerHTML = `<div class="bar"><h1>Namaste, ${esc(ME.name.split(' ')[0])}</h1><span class="muted">${esc(fmtDate(today()))}</span></div>
    <div class="stats c${Math.min(tiles.length, 6)}" aria-label="Today at a glance">${tiles.join('')}</div><div class="quick">${quick}</div>
    ${can('receptionist', 'doctor') ? `<div class="section-title"><h2>Today's appointments</h2><a href="#/${can('doctor') ? 'opd' : 'appointments'}">${can('doctor') ? 'Open OPD queue' : 'Manage'} →</a></div>
    ${table(['Time', 'Patient', 'Doctor', 'Reason', 'Status'], appts.map(a =>
      `<tr class="link" data-h="#/patient/${esc(a.patient_id)}"><td><b>${esc(fmtTime(a.starts_at))}</b></td><td>${esc(fullName(a))} <span class="muted small">${esc(a.patient_code)}</span></td>
       <td>${esc(a.doctor || 'Any')}</td><td>${esc(a.reason)}</td><td>${badge(a.status)}</td></tr>`), 'No appointments booked for today.')}` : ''}
    ${can('receptionist', 'doctor') ? `<div class="section-title" id="followups"><h2>Follow-ups due</h2><span class="muted small">Overdue, today and next 7 days · drops off once booked</span></div>
    ${table(['Due', 'Patient', 'Phone', 'Last diagnosis', 'Doctor', ''], fups.map(f => {
      const due = f.days < 0 ? `<span class="badge b-missed">${-f.days} day${f.days === -1 ? '' : 's'} overdue</span>`
        : f.days === 0 ? '<span class="badge b-booked">Today</span>' : `<span class="badge">In ${f.days} day${f.days === 1 ? '' : 's'}</span>`;
      const book = `#/appointments?book=1&patient=${encodeURIComponent(f.patient_id)}&reason=Follow-up${f.days > 0 ? '&date=' + ymd(f.followup_date) : ''}`;
      return `<tr><td>${due}<div class="muted small">${esc(fmtDate(f.followup_date))}</div></td>
        <td><a href="#/patient/${esc(f.patient_id)}">${esc(fullName(f))}</a> <span class="muted small">${esc(f.patient_code)}</span></td>
        <td class="nowrap">${esc(f.phone || '—')}</td><td>${esc(f.diagnosis || '—')}</td><td>${esc(f.doctor)}</td>
        <td><div class="row-actions"><a class="btn sm primary" href="${book}">Book</a>${f.phone ? `<a class="btn sm" href="tel:${esc(f.phone)}">Call</a>` : ''}</div></td></tr>`;
    }), 'No follow-ups due. Set a follow-up date when finalising a consultation.')}` : ''}
    ${ME.role === 'therapist' ? `<div class="section-title"><h2>My therapies today</h2><a href="#/therapy">Open schedule →</a></div>
    ${table(['Time', 'Patient', 'Therapy', 'Status'], ther.map(x => `<tr><td><b>${esc(fmtTime(x.starts_at))}</b></td><td>${esc(fullName(x))}</td><td>${esc(x.therapy || 'Therapy')}</td><td>${badge(x.status)}</td></tr>`), 'No therapies assigned to you today.')}` : ''}
    ${can('receptionist', 'doctor') ? `<div class="section-title" id="reminders"><h2>Reminders for tomorrow</h2><span class="muted small">${esc(fmtDate(tmr))} · tap WhatsApp to send</span></div>
    ${table(['Time', 'Patient', 'For', 'Phone', ''], rem.map(r => {
      const what = r.kind === 'therapy' ? `${r.therapy || 'Therapy'}${r.staff ? ' with ' + r.staff : ''}` : `Appointment${r.staff ? ' with ' + r.staff : ''}`;
      const wa = r.phone ? waLink(r.phone, `Namaste ${fullName(r)}, this is a reminder from Aas Ayurveda: your ${r.kind === 'therapy' ? (r.therapy || 'therapy') + ' session' : 'appointment'} is tomorrow, ${fmtDate(r.starts_at)} at ${fmtTime(r.starts_at)}. Please arrive 10 minutes early.`) : '';
      return `<tr><td><b>${esc(fmtTime(r.starts_at))}</b></td><td><a href="#/patient/${esc(r.patient_id)}">${esc(fullName(r))}</a> <span class="muted small">${esc(r.patient_code)}</span></td>
        <td>${esc(what)}</td><td class="nowrap">${esc(r.phone || '—')}</td>
        <td>${wa ? `<a class="btn sm primary" href="${esc(wa)}" target="_blank" rel="noopener">WhatsApp</a>` : '<span class="muted small">No phone</span>'}</td></tr>`;
    }), 'Nothing booked for tomorrow.')}` : ''}`;
  linkRows(view);
  if (['followups', 'reminders'].includes(params.focus)) $('#' + params.focus)?.scrollIntoView({ block: 'start' });
}

// ---------- patients ----------
async function deletePatient(p) {
  if (!confirm(`Delete ${fullName(p)} (${p.patient_code})?\n\nThis also deletes all their appointments, consultations and prescriptions. It cannot be undone.`)) return false;
  await api('patients.delete', { id: p.id });
  toast('Patient deleted');
  return true;
}

// "Today", "Yesterday", "5 days ago", then a date.
function ago(v) {
  if (!v) return '';
  const d = Math.round((new Date(today() + 'T00:00:00') - new Date(ymd(localDT(new Date(v))) + 'T00:00:00')) / 864e5);
  return d === 0 ? 'Today' : d === 1 ? 'Yesterday' : d < 31 ? `${d} days ago` : fmtDate(v);
}
const initials = p => (fullName(p) === 'Unnamed patient' ? '?' : fullName(p).split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase());

async function patients(view) {
  const edit = can('receptionist', 'doctor');
  view.innerHTML = `<div class="bar"><div class="grow"><h1>Patients</h1><p class="muted small" id="count" aria-live="polite"></p></div>
      ${edit ? '<a class="btn primary" href="#/patient-new">Register patient</a>' : ''}</div>
    <div class="bar"><input type="search" id="q" placeholder="Search name, phone or AAS ID…" aria-label="Search patients" class="grow">
    <select id="st" aria-label="Patient status"><option value="active">Active</option><option value="inactive">Inactive</option><option value="archived">Archived</option><option value="all">All</option></select></div>
    <div id="list"></div>`;
  const load = async () => {
    const q = $('#q').value.trim();
    const rows = await api('patients.search', { q, status: $('#st').value });
    const total = rows[0]?.total || 0;
    $('#count').textContent = total ? `${total} patient${total === 1 ? '' : 's'}${total > rows.length ? ` · showing the ${rows.length} newest, search to find others` : ''}` : '';
    const empty = q ? `No patient matches “${q}”.` : 'No patients yet. Register the first one.';
    $('#list').innerHTML = table(['Patient', 'Phone', 'Last visit', 'Next appointment', ...(edit ? [''] : [])], rows.map(p => {
      const meta = dots(p.patient_code, `${age(p.dob)} ${p.gender ? p.gender[0].toUpperCase() : ''}`.trim(), p.status !== 'active' ? p.status : '');
      const next = p.next_visit ? `<span class="nowrap">${esc(fmtDate(p.next_visit))}</span><div class="muted small">${esc(fmtTime(p.next_visit))}</div>` : '<span class="muted">—</span>';
      return `<tr class="link" data-id="${esc(p.id)}">
        <td><div class="who"><span class="avatar" aria-hidden="true">${esc(initials(p))}</span><div><b>${esc(fullName(p))}</b><div class="muted small">${esc(meta)}</div></div></div></td>
        <td class="nowrap">${p.phone ? `<a href="tel:${esc(p.phone)}">${esc(p.phone)}</a>` : '<span class="muted">—</span>'}</td>
        <td class="nowrap">${p.last_visit ? esc(ago(p.last_visit)) : '<span class="muted">No visit yet</span>'}</td>
        <td>${next}</td>
        ${edit ? `<td><div class="row-actions">${p.next_visit ? '' : `<a class="btn sm primary" href="#/appointments?book=1&patient=${esc(p.id)}">Book</a>`}<a class="btn sm" href="#/patient-edit/${esc(p.id)}">Edit</a>${can('admin') ? `<button type="button" class="sm danger" data-del="${esc(p.id)}">Delete</button>` : ''}</div></td>` : ''}</tr>`;
    }), empty);
    $$('tr.link', view).forEach(tr => (tr.onclick = e => { if (!e.target.closest('a, button')) location.hash = '#/patient/' + tr.dataset.id; }));
    $$('[data-del]', view).forEach(b => (b.onclick = act(async () => { if (await deletePatient(rows.find(p => p.id === b.dataset.del))) load(); })));
  };
  let timer;
  $('#q').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(load, 250); });
  $('#st').onchange = load;
  await load();
}

async function patientForm(view, id) {
  const p = id ? (await api('patients.profile', { id })).patient : {};
  view.innerHTML = `<div class="bar"><h1>${id ? 'Edit patient' : 'Register patient'}</h1>${id ? `<span class="code">${esc(p.patient_code)}</span>` : ''}</div>
  <form>
    <fieldset><legend>Personal details</legend><div class="grid">
      ${field('first_name', 'First name', 'text', { value: p.first_name })}
      ${field('last_name', 'Last name', 'text', { value: p.last_name })}
      ${field('dob', 'Date of birth', 'date', { value: ymd(p.dob) })}
      ${field('gender', 'Gender', 'select', { value: p.gender, options: [['', '—'], ['female', 'Female'], ['male', 'Male'], ['other', 'Other']] })}
      ${id ? field('status', 'Status', 'select', { value: p.status, options: [['active', 'Active'], ['inactive', 'Inactive'], ['archived', 'Archived']] }) : ''}
    </div></fieldset>
    <fieldset><legend>Contact</legend><div class="grid">
      ${field('phone', 'Mobile', 'tel', { value: p.phone })}
      ${field('email', 'Email', 'email', { value: p.email })}
      ${field('address_line', 'Address', 'text', { value: p.address_line, full: true })}
    </div></fieldset>
    <div class="actions"><a class="btn" href="${id ? '#/patient/' + esc(id) : '#/patients'}">Cancel</a><button class="primary">${id ? 'Save changes' : 'Register patient'}</button></div>
  </form>`;
  bindSubmit($('form', view), async d => {
    if (id) { await api('patients.update', { id, ...d }); toast('Patient updated'); location.hash = '#/patient/' + id; return; }
    let r;
    try { r = await api('patients.create', d); }
    catch (e) {
      if (e.status !== 409 || !confirm(e.message + '\n\nRegister as a new patient anyway?')) throw e;
      r = await api('patients.create', { ...d, force: true });
    }
    toast(`Registered ${r.patient_code}`);
    location.hash = '#/patient/' + r.id;
  });
}

async function patientView(view, id) {
  const d = await api('patients.profile', { id });
  const p = d.patient;
  view.innerHTML = `<div class="bar"><h1>${esc(fullName(p))}</h1>
      ${can('receptionist', 'doctor') ? `<a class="btn" href="#/patient-edit/${esc(id)}">Edit</a><a class="btn" href="#/appointments?book=1&patient=${esc(id)}">Book appointment</a>` : ''}
      ${can('admin') ? '<button type="button" class="danger" id="delp">Delete</button>' : ''}
      ${can('doctor') ? `<a class="btn" href="#/therapy?add=1&patient=${esc(id)}">Schedule therapy</a><button class="primary" id="consult">Start consultation</button>` : ''}</div>
    <div class="two"><div class="card pcard">
      <div class="code">${esc(p.patient_code)}</div> ${badge(p.status)}
      <dl class="kv">
        <dt>Age / sex</dt><dd>${esc(age(p.dob))} ${esc(p.gender || '')}</dd>
        <dt>DOB</dt><dd>${esc(fmtDate(ymd(p.dob)))}</dd>
        <dt>Mobile</dt><dd>${esc(p.phone)}</dd><dt>Email</dt><dd>${esc(p.email)}</dd>
        <dt>Address</dt><dd>${esc([p.address_line, p.city, p.state, p.pincode].filter(Boolean).join(', '))}</dd>
        <dt>Registered</dt><dd>${esc(fmtDate(p.created_at))}</dd>
      </dl></div><div id="ptabs"></div></div>`;
  if ($('#delp')) $('#delp').onclick = act(async () => { if (await deletePatient(p)) location.hash = '#/patients'; });
  if ($('#consult')) $('#consult').onclick = act(async () => {
    const r = await api('consult.start', { patient_id: id });
    location.hash = '#/consult/' + r.id;
  });
  const t = [];
  if (d.consultations) t.push(['visits', `Consultations (${d.consultations.length})`, b => {
    b.innerHTML = table(['Date', 'Doctor', 'Complaint', 'Diagnosis', 'Status'], d.consultations.map(c =>
      `<tr class="link" data-h="#/consult/${c.id}"><td>${esc(fmtDate(c.created_at))}</td><td>${esc(c.doctor)}</td><td>${esc(c.chief_complaint)}</td><td>${esc(c.diagnosis)}</td><td>${badge(c.status)}</td></tr>`), 'No consultations yet.');
    linkRows(b);
  }]);
  t.push(['appts', `Appointments (${d.appointments.length})`, b => {
    b.innerHTML = table(['When', 'Doctor', 'Reason', 'Status'], d.appointments.map(a =>
      `<tr><td>${esc(fmtDT(a.starts_at))}</td><td>${esc(a.doctor)}</td><td>${esc(a.reason)}</td><td>${badge(a.status)}</td></tr>`), 'No appointments.');
  }]);
  t.push(['therapy', `Therapies (${d.therapies.length})`, b => {
    b.innerHTML = table(['When', 'Therapy', 'Therapist', 'Status'], d.therapies.map(x =>
      `<tr><td class="nowrap">${esc(fmtDT(x.starts_at))}</td><td>${esc(x.therapy || 'Therapy')}${x.duration_min ? ` <span class="muted small">${esc(x.duration_min)} min</span>` : ''}</td><td>${esc(x.therapist || '—')}</td><td>${badge(x.status)}</td></tr>`), 'No therapies scheduled.');
  }]);
  tabs($('#ptabs'), t);
}

function linkRows(el) { $$('tr[data-h]', el).forEach(tr => (tr.onclick = () => (location.hash = tr.dataset.h))); }

// ---------- appointments ----------
async function appointments(view, _id, params) {
  const doctors = (await api('staff.options')).filter(s => s.role === 'doctor');
  const docOpts = [['', 'Any doctor'], ...doctors.map(d => [d.id, d.name])];
  view.innerHTML = `<div class="bar"><h1>Appointments</h1>
      <input type="date" id="day" aria-label="Day" value="${esc(params.day || today())}"><select id="doc" aria-label="Doctor">${docOpts.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('')}</select>
      ${can('receptionist', 'doctor') ? '<button class="primary" id="book">Book appointment</button>' : ''}</div><div id="list"></div>`;
  const load = async () => {
    const rows = await api('appointments.list', { ...dayRange($('#day').value), doctor_id: $('#doc').value });
    $('#list').innerHTML = table(['Time', 'Patient', 'Doctor', 'Reason', 'Status', ''], rows.map(a => {
      const btns = [];
      if (can('receptionist') && a.status === 'booked') btns.push(`<button class="sm" data-s="arrived" data-id="${a.id}">Arrived</button>`);
      if (can('receptionist') && ['booked', 'arrived'].includes(a.status)) btns.push(`<button class="sm" data-s="no_show" data-id="${a.id}">No-show</button><button class="sm danger" data-s="cancelled" data-id="${a.id}">Cancel</button>`);
      if (can('doctor') && ['booked', 'arrived', 'in_consult'].includes(a.status)) btns.push(`<button class="sm primary" data-start="${a.id}" data-p="${esc(a.patient_id)}">${a.consultation_id ? 'Continue' : 'Consult'}</button>`);
      if (can('doctor') && a.consultation_id && a.status === 'done') btns.push(`<a class="btn sm" href="#/consult/${a.consultation_id}">View</a>`);
      return `<tr><td><b>${esc(fmtTime(a.starts_at))}</b></td><td><a href="#/patient/${esc(a.patient_id)}">${esc(fullName(a))}</a><div class="muted small">${esc(dots(a.patient_code, a.phone))}</div></td>
        <td>${esc(a.doctor || 'Any')}</td><td>${esc(a.reason)}</td><td>${badge(a.status)}</td><td><div class="row-actions">${btns.join('')}</div></td></tr>`;
    }), 'No appointments on this day.');
    $$('[data-s]', view).forEach(b => (b.onclick = act(async () => { await api('appointments.setStatus', { id: b.dataset.id, status: b.dataset.s }); load(); })));
    $$('[data-start]', view).forEach(b => (b.onclick = act(async () => {
      const r = await api('consult.start', { patient_id: b.dataset.p, appointment_id: Number(b.dataset.start) });
      location.hash = '#/consult/' + r.id;
    })));
  };
  $('#day').onchange = load; $('#doc').onchange = load;
  const openBook = async () => {
    let patient = null;
    const preset = params.patient ? (await api('patients.profile', { id: params.patient })).patient : null;
    const d = modal('Book appointment', `<div class="grid">
        <div class="fld full"><span>Patient *</span><div id="pp"></div></div>
        ${field('doctor_id', 'Doctor', 'select', { options: [['', 'Any available'], ...doctors.map(x => [x.id, x.name])], value: ME.role === 'doctor' ? ME.id : '' })}
        ${field('starts_at', 'Date & time', 'datetime-local', { value: /^\d{4}-\d{2}-\d{2}$/.test(params.date || '') ? params.date + 'T10:00' : localDT() })}
        ${field('reason', 'Reason / complaint', 'text', { full: true, value: params.reason || '' })}
        ${field('walk_in', 'Walk-in: patient is here now (mark arrived)', 'checkbox', { full: true })}</div>`,
    async f => {
      if (!patient) throw new Error('Choose a patient');
      await api('appointments.create', { ...f, patient_id: patient.id, starts_at: f.starts_at ? new Date(f.starts_at).toISOString() : undefined });
      toast('Appointment booked');
      if (f.starts_at) $('#day').value = f.starts_at.slice(0, 10);
      load();
    }, 'Book');
    patientPicker($('#pp', d), p => (patient = p), preset);
  };
  if ($('#book')) $('#book').onclick = act(openBook);
  await load();
  if (params.book && $('#book')) openBook();
}

// ---------- therapy schedule ----------
// Repeat interval in days → label. Number of sessions decides how long it runs.
const REPEAT = [[1, 'Daily'], [2, 'Alternate days'], [3, 'Every 3 days'], [4, 'Every 4 days'], [7, 'Weekly'], [14, 'Every 2 weeks'], [30, 'Monthly (every 30 days)']];
const THERAPIES = ['Abhyanga', 'Shirodhara', 'Swedana', 'Pizhichil', 'Udvartana', 'Nasya', 'Basti', 'Kati Basti', 'Janu Basti', 'Virechana', 'Vamana', 'Raktamokshana', 'Netra Tarpana', 'Patra Pinda Sweda'];
async function therapy(view, _id, params) {
  const staff = can('receptionist', 'doctor') ? await api('staff.options') : [];
  const therapists = staff.filter(s => s.role === 'therapist');
  view.innerHTML = `<div class="bar"><h1>${ME.role === 'therapist' ? 'My therapy schedule' : 'Therapy schedule'}</h1>
      <input type="date" id="day" aria-label="Day" value="${esc(params.day || today())}">
      ${therapists.length ? `<select id="thf" aria-label="Therapist"><option value="">All therapists</option>${therapists.map(x => `<option value="${x.id}">${esc(x.name)}</option>`).join('')}</select>` : ''}
      ${can('doctor') ? '<button class="primary" id="add">Schedule therapy</button>' : ''}</div>
    <datalist id="therapy-names">${THERAPIES.map(n => `<option value="${esc(n)}">`).join('')}</datalist><div id="list"></div>`;
  const thOpts = [['', 'Not assigned yet'], ...therapists.map(x => [x.id, x.name])];
  const form = (x, isNew) => `<div class="grid">
      ${isNew ? '<div class="fld full"><span>Patient *</span><div id="pp"></div></div>' : ''}
      <label class="fld full"><span>Therapy</span><input name="therapy" list="therapy-names" value="${esc(x.therapy || '')}" placeholder="e.g. Shirodhara"></label>
      ${field('starts_at', isNew ? 'First session date & time' : 'Date & time', 'datetime-local', { required: true, value: x.starts_at ? localDT(new Date(x.starts_at)) : (params.date ? params.date + 'T10:00' : localDT()) })}
      ${isNew ? field('every', 'Repeat', 'select', { value: 1, options: REPEAT }) + field('sessions', 'Number of sessions', 'number', { value: 1, min: 1 }) : ''}
      ${field('duration_min', 'Duration (minutes)', 'number', { value: x.duration_min ?? '', min: 0 })}
      ${field('therapist_id', 'Therapist', 'select', { value: x.therapist_id || '', options: thOpts })}
      ${field('notes', 'Notes for therapist', 'textarea', { full: true, value: x.notes })}</div>`;
  const load = async () => {
    const rows = await api('therapy.list', { ...dayRange($('#day').value), therapist_id: $('#thf')?.value });
    $('#list').innerHTML = table(['Time', 'Patient', 'Therapy', 'Therapist', 'Status', ''], rows.map(x => {
      const b = [];
      if (x.status === 'scheduled' && can('therapist')) b.push(`<button class="sm primary" data-s="done" data-id="${x.id}">Done</button><button class="sm" data-s="missed" data-id="${x.id}">Missed</button>`);
      if (can('doctor')) {
        b.push(`<button class="sm" data-edit="${x.id}">Edit</button>`);
        if (x.status === 'scheduled') b.push(`<button class="sm danger" data-s="cancelled" data-id="${x.id}">Cancel</button>`);
        else b.push(`<button class="sm" data-s="scheduled" data-id="${x.id}">Reopen</button>`);
      }
      const who = can('receptionist', 'doctor') ? `<a href="#/patient/${esc(x.patient_id)}">${esc(fullName(x))}</a>` : esc(fullName(x));
      return `<tr><td class="nowrap"><b>${esc(fmtTime(x.starts_at))}</b>${x.duration_min ? `<div class="muted small">${esc(x.duration_min)} min</div>` : ''}</td>
        <td>${who} <span class="muted small">${esc(x.patient_code)}</span></td>
        <td>${esc(x.therapy || 'Therapy')}${x.notes ? `<div class="muted small">${esc(x.notes)}</div>` : ''}</td><td>${esc(x.therapist || '—')}</td>
        <td>${badge(x.status)}</td><td><div class="row-actions">${b.join('')}</div></td></tr>`;
    }), 'No therapies on this day.');
    $$('[data-s]', view).forEach(btn => (btn.onclick = act(async () => { await api('therapy.setStatus', { id: Number(btn.dataset.id), status: btn.dataset.s }); load(); })));
    $$('[data-edit]', view).forEach(btn => (btn.onclick = () => {
      const x = rows.find(r => r.id === Number(btn.dataset.edit));
      modal('Edit therapy session', form(x, false), async f => {
        await api('therapy.update', { ...f, id: x.id, starts_at: new Date(f.starts_at).toISOString() });
        toast('Session updated'); $('#day').value = f.starts_at.slice(0, 10); load();
      });
    }));
  };
  $('#day').onchange = load;
  if ($('#thf')) $('#thf').onchange = load;
  const openAdd = async () => {
    let patient = null;
    const preset = params.patient ? (await api('patients.profile', { id: params.patient })).patient : null;
    const d = modal('Schedule therapy', form({}, true), async f => {
      if (!patient) throw new Error('Choose a patient');
      const r = await api('therapy.create', { ...f, patient_id: patient.id, starts_at: new Date(f.starts_at).toISOString() });
      toast(r.count > 1 ? `${r.count} sessions scheduled` : 'Session scheduled');
      $('#day').value = f.starts_at.slice(0, 10); load();
    }, 'Schedule');
    patientPicker($('#pp', d), p => (patient = p), preset);
  };
  if ($('#add')) $('#add').onclick = act(openAdd);
  await load();
  if (params.add && $('#add')) openAdd();
}

// ---------- OPD workspace (doctor) ----------
async function opd(view) {
  const { queue, drafts } = await api('opd.queue', dayRange(today()));
  view.innerHTML = `<div class="bar"><h1>OPD Workspace</h1><span class="muted">${esc(fmtDate(today()))}</span></div>
    <div class="card"><h3>Walk-in consultation</h3><div class="bar"><div id="pp" class="grow"></div><button class="primary" id="go" disabled>Start consultation</button></div></div>
    ${drafts.length ? `<h2>Unfinished drafts</h2>${table(['Started', 'Patient', ''], drafts.map(c =>
      `<tr class="link" data-h="#/consult/${c.id}"><td>${esc(fmtDT(c.created_at))}</td><td>${esc(fullName(c))} <span class="muted">${esc(c.patient_code)}</span></td><td>${badge('draft')}</td></tr>`))}` : ''}
    <h2>Today's queue</h2>
    ${table(['Time', 'Patient', 'Reason', 'Status', ''], queue.map(a =>
      `<tr><td><b>${esc(fmtTime(a.starts_at))}</b></td><td>${esc(fullName(a))}<div class="muted small">${esc(dots(a.patient_code, `${age(a.dob)} ${a.gender || ''}`))}</div></td>
       <td>${esc(a.reason)}</td><td>${badge(a.status)}</td>
       <td>${a.status === 'done' ? (a.consultation_id ? `<a class="btn sm" href="#/consult/${a.consultation_id}">View</a>` : '')
          : `<button class="sm primary" data-start="${a.id}" data-p="${esc(a.patient_id)}">${a.consultation_id ? 'Continue' : 'Start'}</button>`}</td></tr>`),
      'No patients in the queue today.')}`;
  linkRows(view);
  let patient = null;
  patientPicker($('#pp'), p => { patient = p; $('#go').disabled = !p; });
  $('#go').onclick = act(async () => { const r = await api('consult.start', { patient_id: patient.id }); location.hash = '#/consult/' + r.id; });
  $$('[data-start]', view).forEach(b => (b.onclick = act(async () => {
    const r = await api('consult.start', { patient_id: b.dataset.p, appointment_id: Number(b.dataset.start) });
    location.hash = '#/consult/' + r.id;
  })));
}

// Ayurveda assessment form spec: [key, label, type, options]. Stored flat in consultations.assessment.
const LEVEL = ['', 'Kshaya (decreased)', 'Sama (balanced)', 'Vriddhi (increased)', 'Prakopa (aggravated)'];
const DHATU_LEVEL = ['', 'Kshaya', 'Sama', 'Vriddhi'];
const ASSESSMENT = [
  ['Prakriti — constitution', [
    ['prakriti.type', 'Prakriti', 'select', ['', 'Vata', 'Pitta', 'Kapha', 'Vata-Pitta', 'Pitta-Kapha', 'Vata-Kapha', 'Sama (Tridoshaja)']],
    ['prakriti.vata', 'Vata %', 'number'], ['prakriti.pitta', 'Pitta %', 'number'], ['prakriti.kapha', 'Kapha %', 'number'],
    ['prakriti.notes', 'Notes', 'textarea']]],
  ['Vikriti — current imbalance', [
    ['vikriti.vata', 'Vata', 'select', LEVEL], ['vikriti.pitta', 'Pitta', 'select', LEVEL], ['vikriti.kapha', 'Kapha', 'select', LEVEL],
    ['vikriti.notes', 'Observations', 'textarea']]],
  ['Agni & Koshta', [
    ['agni.type', 'Agni', 'select', ['', 'Samagni', 'Vishamagni', 'Tikshnagni', 'Mandagni']], ['agni.notes', 'Agni notes', 'text'],
    ['koshta.type', 'Koshta', 'select', ['', 'Mridu', 'Madhyama', 'Krura']], ['koshta.notes', 'Koshta notes', 'text']]],
  ['Dhatu', [
    ...['Rasa', 'Rakta', 'Mamsa', 'Meda', 'Asthi', 'Majja', 'Shukra / Artava'].map(d => ['dhatu.' + d.split(' ')[0].toLowerCase(), d, 'select', DHATU_LEVEL]),
    ['dhatu.notes', 'Dhatu notes', 'textarea']]],
  ['Mala', [['mala.purisha', 'Purisha (stool)', 'text'], ['mala.mutra', 'Mutra (urine)', 'text'], ['mala.sweda', 'Sweda (sweat)', 'text']]],
  ['Nadi & Ashtavidha Pariksha', [
    ['nadi.findings', 'Nadi Pariksha findings', 'textarea'], ['exam.jihva', 'Jihva (tongue)', 'text'], ['exam.shabda', 'Shabda (voice)', 'text'],
    ['exam.sparsha', 'Sparsha (touch/skin)', 'text'], ['exam.drik', 'Drik (eyes)', 'text'], ['exam.akriti', 'Akriti (build)', 'text']]],
  ['Vitals', [['vitals.bp', 'BP (mmHg)', 'text'], ['vitals.pulse', 'Pulse /min', 'number'], ['vitals.temp', 'Temp °F', 'number'],
    ['vitals.weight', 'Weight kg', 'number'], ['vitals.height', 'Height cm', 'number']]],
  ['Examination', [['exam.symptoms', 'Symptoms', 'textarea'], ['exam.observations', 'Clinical observations', 'textarea']]],
];
const FREQ = ['', 'OD – once daily', 'BD – twice daily', 'TDS – thrice daily', 'QID – four times', 'HS – at bedtime', 'SOS – as needed', 'Before food', 'After food'];

async function consult(view, id) {
  const d = await api('consult.get', { id });
  const c = d.consultation, p = d.patient, ro = !d.editable;
  const A = c.assessment || {};
  const dis = ro ? ' disabled' : '';
  const rxRow = (r = {}) => `<tr>
      <td><input name="medicine_name" value="${esc(r.medicine_name)}" placeholder="Medicine"${dis}></td>
      <td><input name="dose" value="${esc(r.dose)}" placeholder="e.g. 2 tab"${dis}></td>
      <td><select name="frequency"${dis}>${FREQ.map(f => `<option${f === (r.frequency || '') ? ' selected' : ''}>${esc(f)}</option>`).join('')}</select></td>
      <td><input name="anupana" value="${esc(r.anupana)}" placeholder="warm water"${dis}></td>
      <td><input name="duration_days" type="number" min="0" value="${esc(r.duration_days)}"${dis}></td>
      <td><input name="instructions" value="${esc(r.instructions)}"${dis}></td>
      <td class="no-print">${ro ? '' : '<button type="button" class="sm danger icon" data-del aria-label="Remove this medicine">✕</button>'}</td></tr>`;

  view.innerHTML = `<div class="bar"><h1>Consultation</h1>${badge(c.status)}<span class="muted">${esc(fmtDT(c.created_at))} · Dr ${esc(c.doctor)}</span>
      <button type="button" id="print">Print</button></div>
    <div class="print-only">${LOGO}<p><b>${esc(fullName(p))}</b> · ${esc(dots(p.patient_code, `${age(p.dob)} ${p.gender || ''}`, p.phone))}</p></div>
    <div class="two"><aside class="no-print">
      <div class="card pcard"><div class="name"><a href="#/patient/${esc(p.id)}">${esc(fullName(p))}</a></div>
        <div class="code">${esc(p.patient_code)}</div><div class="muted">${esc(dots(`${age(p.dob)} ${p.gender || ''}`, p.phone))}</div></div>
      <div class="card"><h3>Previous visits</h3><ul class="list-plain">${d.history.map(h =>
        `<li><a href="#/consult/${h.id}">${esc(fmtDate(h.created_at))}</a> ${h.status === 'draft' ? badge('draft') : ''}<br><span class="muted">${esc(h.diagnosis || h.chief_complaint || '—')} · ${esc(h.doctor)}</span></li>`).join('') || '<li class="muted">First visit</li>'}</ul></div>
    </aside>
    <form id="cf">
      <fieldset><legend>Presenting complaint</legend><div class="grid">
        ${field('chief_complaint', 'Chief complaint', 'textarea', { value: c.chief_complaint, full: true, disabled: ro })}
        ${field('history', 'History of present illness / past history', 'textarea', { value: c.history, full: true, rows: 3, disabled: ro })}</div></fieldset>
      ${ASSESSMENT.map(([title, fields], i) => `<details class="sec"${i < 2 || ro ? ' open' : ''}><summary>${esc(title)}</summary><div class="grid">
        ${fields.map(([k, l, t, opts]) => field('as:' + k, l, t, { value: A[k], options: opts, full: t === 'textarea', disabled: ro })).join('')}</div></details>`).join('')}
      <fieldset><legend>Diagnosis & plan</legend><div class="grid">
        ${field('diagnosis', 'Diagnosis (Roga / Vyadhi)', 'textarea', { value: c.diagnosis, full: true, disabled: ro })}
        ${field('treatment_plan', 'Treatment plan (Chikitsa)', 'textarea', { value: c.treatment_plan, full: true, rows: 3, disabled: ro })}</div></fieldset>
      <fieldset><legend>Prescription (Aushadhi)</legend><div class="tbl-wrap"><table class="lines" id="rx">
        <thead><tr><th>Medicine</th><th>Dose</th><th>Frequency</th><th>Anupana</th><th>Days</th><th>Instructions</th><th></th></tr></thead>
        <tbody>${(d.rx.length ? d.rx : ro ? [] : [{}]).map(rxRow).join('')}</tbody></table></div>
        ${ro ? '' : '<button type="button" class="sm" id="addrx">+ Add medicine</button>'}</fieldset>
      <fieldset><legend>Advice & follow-up</legend><div class="grid">
        ${field('advice', 'Pathya–Apathya (diet & lifestyle advice)', 'textarea', { value: c.advice, full: true, rows: 3, disabled: ro })}
        ${field('followup_date', 'Follow-up date', 'date', { value: ymd(c.followup_date), disabled: ro })}
        ${field('next_at', ro ? 'Next appointment' : 'Next appointment (booked when you finalise)', 'datetime-local', { value: c.next_at ? localDT(new Date(c.next_at)) : '', disabled: ro })}</div></fieldset>
      ${ro ? `<p class="muted small no-print">${c.status === 'final' ? 'Finalised — read only.' : 'Draft by another doctor — read only.'}</p>` : `<div class="actions sticky-actions">
        <button type="button" class="danger" id="discard">Discard draft</button>
        <button value="draft">Save draft</button><button class="primary" value="final">Finalise consultation</button></div>`}
    </form></div>`;

  $('#print').onclick = () => window.print();
  if (ro) return;
  const wireDel = () => $$('[data-del]', view).forEach(b => (b.onclick = () => b.closest('tr').remove()));
  wireDel();
  $('#addrx').onclick = () => { $('#rx tbody').insertAdjacentHTML('beforeend', rxRow()); wireDel(); };
  $('#discard').onclick = act(async () => {
    if (!confirm('Discard this draft consultation? This cannot be undone.')) return;
    await api('consult.discard', { id: c.id });
    toast('Draft discarded');
    location.hash = '#/opd';
  });
  const rowsOf = sel => $$(sel + ' tbody tr', view).map(tr => Object.fromEntries($$('input,select', tr).map(i => [i.name, i.value])));
  bindSubmit($('#cf'), async (f, btn) => {
    const finalize = btn && btn.value === 'final';
    if (finalize && !confirm('Finalise? The consultation will be locked.')) return;
    const assessment = {};
    for (const [k, v] of Object.entries(f)) if (k.startsWith('as:') && v !== '') assessment[k.slice(3)] = v;
    const r = await api('consult.save', {
      id: c.id, finalize, assessment, rx: rowsOf('#rx'),
      chief_complaint: f.chief_complaint, history: f.history, diagnosis: f.diagnosis,
      treatment_plan: f.treatment_plan, advice: f.advice, followup_date: f.followup_date,
      next_at: f.next_at ? new Date(f.next_at).toISOString() : '',
    });
    toast(!finalize ? 'Draft saved' : r.next_appointment ? `Consultation finalised · next appointment booked for ${fmtDT(r.next_appointment.starts_at)}` : 'Consultation finalised');
    if (finalize) route();
  });
}

// ---------- audit log, in plain words ----------
const AUDIT_THING = { patient: 'Patient', appointment: 'Appointment', consultation: 'Consultation', therapy: 'Therapy session', staff: 'Member', branch: 'Branch' };
const AUDIT_VERB = { create: 'Created', update: 'Updated', delete: 'Deleted', finalize: 'Finalised', discard: 'Discarded draft', login: 'Logged in', change_password: 'Changed password' };
const AUDIT_FIELD = {
  first_name: 'First name', last_name: 'Last name', dob: 'Date of birth', gender: 'Gender', phone: 'Phone', email: 'Email', address_line: 'Address',
  city: 'City', state: 'State', pincode: 'PIN', status: 'Status', consent_comm: 'Reminders OK', privacy_ack: 'Privacy accepted',
  diagnosis: 'Diagnosis', rx: 'Medicines', starts_at: 'When', reason: 'Reason', therapy: 'Therapy', sessions: 'Sessions', every: 'Every (days)',
  duration_min: 'Minutes', notes: 'Notes', name: 'Name', username: 'Username', role: 'Role', active: 'Active', password_changed: 'Password changed',
  code: 'Code', address: 'Address', patient_code: 'Patient', consultations: 'Consultations removed', appointments: 'Appointments removed',
  from_consultation: 'From consultation', followup_date: 'Follow-up',
};
function auditAction(l) {
  if (l.action === 'login') return 'Logged in';
  if (l.action.startsWith('status:')) return `Marked ${l.action.slice(7).replace('_', ' ')}`;
  return `${AUDIT_VERB[l.action] || l.action} ${(AUDIT_THING[l.entity] || l.entity).toLowerCase()}`;
}
function auditAbout(l) {
  const d = l.data || {};
  if (l.patient_code) return `${l.patient_code} ${fullName(l)}`;
  if (l.entity === 'patient' && (d.patient_code || d.first_name || d.last_name)) return dots(d.patient_code, fullName(d)); // patient since deleted: use the name kept in the log
  if (l.entity === 'staff') return l.member_name || '';
  return l.entity === 'branch' ? d.name || '' : '';
}
// Only fields that hold something, as "Label: value"; ids and internal bits are left out.
function auditDetails(data) {
  if (!data) return '';
  const skip = new Set(['branch_id', 'patient_id', 'doctor_id', 'therapist_id', 'created_by', 'assessment', 'next_appointment_id']);
  return Object.entries(data).filter(([k, v]) => !skip.has(k) && v !== null && v !== '' && v !== false && typeof v !== 'object')
    .map(([k, v]) => `${AUDIT_FIELD[k] || k.replace(/_/g, ' ')}: ${v === true ? 'Yes' : /^\d{4}-\d{2}-\d{2}T/.test(v) ? fmtDT(v) : v}`).join(' · ');
}

// ---------- admin ----------
async function admin(view) {
  if (ME.role !== 'admin') { location.hash = '#/dashboard'; return; } // Admin page is admins only
  view.innerHTML = '<div class="bar"><h1>Administration</h1></div><div id="t"></div>';
  const ROLE_OPTS = [['receptionist', 'Receptionist'], ['doctor', 'Doctor'], ['therapist', 'Therapist'], ['admin', 'Administrator']];
  tabs($('#t'), [
    ['staff', 'Members', async b => {
      const staff = await api('staff.list');
      b.innerHTML = '<div class="bar"><button class="primary" id="add">Add member</button></div>' + table(['Name', 'Username', 'Role', 'Status', ''], staff.map(s =>
        `<tr><td><b>${esc(s.name)}</b><div class="muted small">${esc(s.phone)}</div></td><td>${esc(s.username)}</td><td>${esc(s.role)}</td><td>${badge(s.active ? 'active' : 'inactive')}</td>
         <td><button class="sm" data-edit="${s.id}">Edit</button></td></tr>`));
      const edit = s => modal(s.id ? 'Edit member' : 'Add member', `<div class="grid">
          ${field('name', 'Full name', 'text', { value: s.name, full: true })}
          ${field('username', 'Username', 'text', { required: true, value: s.username })}
          ${field('phone', 'Phone', 'tel', { value: s.phone })}
          ${field('role', 'Role', 'select', { value: s.role || 'receptionist', options: ROLE_OPTS })}
          ${field('password', s.id ? 'New password (leave blank to keep)' : 'Password', 'password', { required: !s.id })}
          ${s.id ? field('active', 'Active (can log in)', 'checkbox', { value: s.active }) : ''}</div>`,
        async f => { if (!f.password) delete f.password; await api('staff.save', { ...f, id: s.id }); toast('Saved'); route(); });
      $('#add').onclick = () => edit({});
      $$('[data-edit]', b).forEach(btn => (btn.onclick = () => edit(staff.find(s => s.id === Number(btn.dataset.edit)))));
    }],
    ['audit', 'Audit log', async b => {
      const rows = await api('audit.list');
      b.innerHTML = table(['When', 'Who', 'Action', 'About', 'Details'], rows.map(l =>
        `<tr><td class="small nowrap">${esc(fmtDT(l.at))}</td><td class="nowrap">${esc(l.staff_name || '—')}</td><td>${esc(auditAction(l))}</td>
         <td>${esc(auditAbout(l))}</td><td class="small muted">${esc(auditDetails(l.data))}</td></tr>`), 'No activity yet.');
    }],
  ]);
}

async function account(view) {
  view.innerHTML = `<div class="bar"><h1>My account</h1></div><div class="card"><dl class="kv"><dt>Name</dt><dd>${esc(ME.name)}</dd><dt>Username</dt><dd>${esc(ME.username)}</dd>
    <dt>Role</dt><dd>${esc(ME.role)}</dd></dl></div>
    <form class="card"><h3>Change password</h3><div class="grid">${field('current', 'Current password', 'password', { required: true })}${field('password', 'New password', 'password', { required: true })}</div>
    <div class="actions"><button class="primary">Change password</button></div></form>`;
  bindSubmit($('form', view), async f => { await api('auth.changePassword', f); toast('Password changed'); $('form', view).reset(); });
}

const ROUTES = {
  dashboard, patients, 'patient-new': v => patientForm(v), 'patient-edit': patientForm, patient: patientView,
  appointments, therapy, opd, consult, admin, account,
};
const ROUTE_NAV = { 'patient-new': 'patients', 'patient-edit': 'patients', patient: 'patients', consult: 'opd' };

new MutationObserver(() => $$('.tbl-wrap tbody tr:not([data-l])').forEach(tr => {
  tr.dataset.l = 1;
  const heads = $$('thead th', tr.closest('table')).map(th => th.textContent.trim());
  [...tr.children].forEach((td, i) => heads[i] && td.setAttribute('data-label', heads[i]));
})).observe(document.body, { childList: true, subtree: true });

boot().catch(e => { $('#app').innerHTML = `<div class="auth"><div class="error">${esc(e.message)}</div></div>`; });
