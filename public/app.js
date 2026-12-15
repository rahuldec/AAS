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
const money = n => '₹' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fullName = p => `${p.first_name || ''} ${p.last_name || ''}`.trim();
const badge = s => `<span class="badge b-${esc(s)}">${esc(String(s).replace('_', ' '))}</span>`;
function age(dob) {
  if (!dob) return '';
  const b = new Date(ymd(dob) + 'T00:00:00'), n = new Date();
  let a = n.getFullYear() - b.getFullYear();
  if (n < new Date(n.getFullYear(), b.getMonth(), b.getDate())) a--;
  return a + 'y';
}

let ME = null;
const can = (...roles) => ME && (ME.role === 'admin' || roles.includes(ME.role));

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
  const extra = `${o.step ? ` step="${o.step}"` : ''}${o.min != null ? ` min="${o.min}"` : ''}${o.list ? ` list="${o.list}"` : ''}${o.disabled ? ' disabled' : ''}`;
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
    try { await fn(formData(form), e.submitter); } catch (err) { toast(err.message, true); }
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
    body.innerHTML = '<p class="muted">Loading…</p>';
    try { await list.find(t => t[0] === k)[2](body); } catch (e) { body.innerHTML = `<div class="error">${esc(e.message)}</div>`; }
  };
  $$('.tabs button', container).forEach(b => (b.onclick = () => show(b.dataset.k)));
  show(initial || list[0][0]);
}

// Search-as-you-type patient chooser. Calls onPick(patient).
function patientPicker(box, onPick, preset) {
  box.classList.add('pp');
  box.innerHTML = `<input type="search" placeholder="Search name, phone or AAS ID…" autocomplete="off"><div class="pp-res"></div><div class="pp-sel"></div>`;
  const q = $('input', box), res = $('.pp-res', box), sel = $('.pp-sel', box);
  let timer, rows = [];
  const pick = p => {
    q.hidden = true; res.innerHTML = '';
    sel.innerHTML = `<span class="chip"><b>${esc(fullName(p))}</b> <span class="muted">${esc(p.patient_code)} · ${esc(p.phone)}</span><button type="button" class="sm">Change</button></span>`;
    $('button', sel).onclick = () => { sel.innerHTML = ''; q.hidden = false; q.value = ''; q.focus(); onPick(null); };
    onPick(p);
  };
  q.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (!q.value.trim()) { res.innerHTML = ''; return; }
      rows = await api('patients.search', { q: q.value });
      res.innerHTML = rows.length
        ? rows.map((r, i) => `<button type="button" data-i="${i}"><b>${esc(fullName(r))}</b> <span class="muted">${esc(r.patient_code)} · ${esc(r.phone)}</span></button>`).join('')
        : '<div class="empty">No patient found</div>';
      $$('button', res).forEach(b => (b.onclick = () => pick(rows[b.dataset.i])));
    }, 250);
  });
  if (preset) pick(preset);
}

// ---------- boot, shell, router ----------
const NAV = [
  ['dashboard', 'Today', null],
  ['patients', 'Patients', null],
  ['appointments', 'Appointments', ['receptionist', 'doctor']],
  ['opd', 'OPD Workspace', ['doctor']],
  ['therapy', 'Panchakarma', ['doctor', 'therapist', 'receptionist']],
  ['pharmacy', 'Pharmacy', ['pharmacist']],
  ['billing', 'Billing', ['receptionist', 'pharmacist']],
  ['admin', 'Admin', []],
];

async function boot() {
  try { ME = await api('auth.me'); } catch { ME = null; }
  if (!ME) {
    const { needsSetup } = await api('setup.status');
    return needsSetup ? setupView() : loginView();
  }
  $('#app').innerHTML = `<div class="shell">
    <aside class="side no-print">
      <div class="brand">AAS <b>Ayurveda</b></div>
      <div class="branch">${esc(ME.branch_name)}</div>
      <nav class="nav">${NAV.filter(n => !n[2] || can(...n[2])).map(([k, l]) => `<a href="#/${k}" data-k="${k}">${esc(l)}</a>`).join('')}</nav>
      <div class="me"><a href="#/account">${esc(ME.name)}</a> · <span class="muted">${esc(ME.role)}</span><br><button type="button" id="logout">Log out</button></div>
    </aside>
    <main id="view"></main></div>`;
  $('#logout').onclick = async () => { await api('auth.logout'); ME = null; location.hash = ''; boot(); };
  route();
}

window.addEventListener('hashchange', () => ME && route());

async function route() {
  const [path, qs] = location.hash.replace(/^#\/?/, '').split('?');
  const [name, id] = path.split('/');
  const params = Object.fromEntries(new URLSearchParams(qs || ''));
  const view = $('#view');
  const fn = ROUTES[name] || ROUTES.dashboard;
  $$('.nav a').forEach(a => a.classList.toggle('on', a.dataset.k === (name || 'dashboard') || (ROUTE_NAV[name] === a.dataset.k)));
  view.innerHTML = '<p class="muted">Loading…</p>';
  window.scrollTo(0, 0);
  try { await fn(view, id && decodeURIComponent(id), params); }
  catch (e) {
    if (e.status === 401) return boot();
    view.innerHTML = `<div class="error">${esc(e.message)}</div>`;
  }
}

function loginView() {
  $('#app').innerHTML = `<div class="auth"><div class="logo">AAS <b>Ayurveda</b></div>
    <form class="card"><h2>Staff login</h2>
      <div class="grid">${field('email', 'Email', 'email', { required: true, full: true })}${field('password', 'Password', 'password', { required: true, full: true })}</div>
      <div class="actions"><button class="primary">Log in</button></div></form></div>`;
  bindSubmit($('form'), async d => { await api('auth.login', d); boot(); });
}

function setupView() {
  $('#app').innerHTML = `<div class="auth"><div class="logo">AAS <b>Ayurveda</b></div>
    <form class="card"><h2>First-time setup</h2><p class="muted small">Creates your clinic and the first administrator account. This screen disappears once done.</p>
      <div class="grid">
        ${field('branch_name', 'Clinic / branch name', 'text', { required: true, full: true, value: 'AAS Ayurveda – Main Clinic' })}
        ${field('branch_code', 'Branch code', 'text', { value: 'MAIN' })}
        ${field('branch_phone', 'Clinic phone', 'tel')}
        ${field('branch_address', 'Clinic address', 'textarea', { full: true })}
        ${field('name', 'Your name', 'text', { required: true, full: true })}
        ${field('email', 'Your email (login)', 'email', { required: true, full: true })}
        ${field('password', 'Password (8+ characters)', 'password', { required: true, full: true })}
      </div><div class="actions"><button class="primary">Create clinic</button></div></form></div>`;
  bindSubmit($('form'), async d => {
    await api('setup.init', d);
    await api('auth.login', { email: d.email, password: d.password });
    boot();
  });
}

// ---------- dashboard ----------
async function dashboard(view) {
  const d = await api('dashboard', dayRange(today()));
  const t = (n, l, href, warn) => `<a class="tile${warn && n > 0 ? ' warn' : ''}" href="${href}"><div class="n">${esc(n)}</div><div class="l">${esc(l)}</div></a>`;
  const tiles = [];
  if (can('receptionist', 'doctor')) tiles.push(t(d.appointments, 'Appointments today', '#/appointments'), t(d.waiting, 'Waiting / booked', can('doctor') ? '#/opd' : '#/appointments', true));
  if (can('receptionist')) tiles.push(t(d.new_patients, 'New patients today', '#/patients'));
  if (can('therapist', 'doctor', 'receptionist')) tiles.push(t(d.sessions, 'Therapy sessions today', '#/therapy'));
  if (can('pharmacist')) tiles.push(t(d.to_dispense, 'Medicines to dispense', '#/pharmacy', true), t(d.low_stock, 'Low-stock medicines', '#/pharmacy?tab=stock', true));
  if (can('receptionist', 'pharmacist')) tiles.push(t(d.unpaid, 'Unpaid invoices', '#/billing', true), t(money(d.collected), 'Collected today', '#/billing'));
  const quick = [
    can('receptionist', 'doctor') && '<a class="btn primary" href="#/patient-new">Register patient</a>',
    can('receptionist', 'doctor') && '<a class="btn" href="#/appointments?book=1">Book appointment</a>',
    can('doctor') && '<a class="btn" href="#/opd">Open OPD workspace</a>',
    can('receptionist', 'pharmacist') && '<a class="btn" href="#/invoice-new">New invoice</a>',
  ].filter(Boolean).join(' ');
  view.innerHTML = `<div class="bar"><h1>Namaste, ${esc(ME.name.split(' ')[0])}</h1><span class="muted">${esc(fmtDate(today()))}</span></div>
    <div class="tiles">${tiles.join('')}</div><div class="bar">${quick}</div>`;
}

// ---------- patients ----------
async function patients(view) {
  view.innerHTML = `<div class="bar"><h1>Patients</h1>${can('receptionist', 'doctor') ? '<a class="btn primary" href="#/patient-new">Register patient</a>' : ''}</div>
    <div class="bar"><input type="search" id="q" placeholder="Search name, phone or AAS ID…" class="grow">
    <select id="st"><option value="active">Active</option><option value="inactive">Inactive</option><option value="archived">Archived</option><option value="all">All</option></select></div>
    <div id="list"></div>`;
  const load = async () => {
    const rows = await api('patients.search', { q: $('#q').value, status: $('#st').value });
    $('#list').innerHTML = table(['ID', 'Name', 'Age / Sex', 'Phone', 'City', 'Status'], rows.map(p =>
      `<tr class="link" data-id="${esc(p.id)}"><td><b>${esc(p.patient_code)}</b></td><td>${esc(fullName(p))}</td><td>${esc(age(p.dob))} ${esc((p.gender || '')[0]?.toUpperCase() || '')}</td><td>${esc(p.phone)}</td><td>${esc(p.city)}</td><td>${badge(p.status)}</td></tr>`),
      'No patients match.');
    $$('tr.link', view).forEach(tr => (tr.onclick = () => (location.hash = '#/patient/' + tr.dataset.id)));
  };
  let timer;
  $('#q').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(load, 250); });
  $('#st').onchange = load;
  await load();
}

async function patientForm(view, id) {
  const p = id ? (await api('patients.profile', { id })).patient : { consent_comm: true };
  view.innerHTML = `<div class="bar"><h1>${id ? 'Edit patient' : 'Register patient'}</h1>${id ? `<span class="code">${esc(p.patient_code)}</span>` : ''}</div>
  <form>
    <fieldset><legend>Personal details</legend><div class="grid">
      ${field('first_name', 'First name', 'text', { required: true, value: p.first_name })}
      ${field('last_name', 'Last name', 'text', { value: p.last_name })}
      ${field('dob', 'Date of birth', 'date', { value: ymd(p.dob) })}
      ${field('gender', 'Gender', 'select', { value: p.gender, options: [['', '—'], ['female', 'Female'], ['male', 'Male'], ['other', 'Other']] })}
      ${id ? field('status', 'Status', 'select', { value: p.status, options: [['active', 'Active'], ['inactive', 'Inactive'], ['archived', 'Archived']] }) : ''}
    </div></fieldset>
    <fieldset><legend>Contact & address</legend><div class="grid">
      ${field('phone', 'Mobile', 'tel', { required: true, value: p.phone })}
      ${field('email', 'Email', 'email', { value: p.email })}
      ${field('address_line', 'Address', 'text', { value: p.address_line, full: true })}
      ${field('city', 'City', 'text', { value: p.city })}
      ${field('state', 'State', 'text', { value: p.state })}
      ${field('pincode', 'PIN code', 'text', { value: p.pincode })}
    </div></fieldset>
    <fieldset><legend>Emergency contact</legend><div class="grid">
      ${field('emergency_name', 'Name', 'text', { value: p.emergency_name })}
      ${field('emergency_relation', 'Relation', 'text', { value: p.emergency_relation })}
      ${field('emergency_phone', 'Phone', 'tel', { value: p.emergency_phone })}
    </div></fieldset>
    <fieldset><legend>Consent</legend><div class="grid">
      ${field('privacy_ack', 'Patient has read and accepted the privacy notice (required)', 'checkbox', { value: p.privacy_ack, full: true, required: !id })}
      ${field('consent_comm', 'Patient agrees to receive SMS / WhatsApp / email reminders', 'checkbox', { value: p.consent_comm, full: true })}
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
      ${can('doctor') ? '<button class="primary" id="consult">Start consultation</button>' : ''}
      ${can('receptionist', 'pharmacist') ? `<a class="btn" href="#/invoice-new?patient=${esc(id)}">New invoice</a>` : ''}</div>
    <div class="two"><div class="card pcard">
      <div class="code">${esc(p.patient_code)}</div> ${badge(p.status)}
      <dl class="kv">
        <dt>Age / sex</dt><dd>${esc(age(p.dob))} ${esc(p.gender || '')}</dd>
        <dt>DOB</dt><dd>${esc(fmtDate(ymd(p.dob)))}</dd>
        <dt>Mobile</dt><dd>${esc(p.phone)}</dd><dt>Email</dt><dd>${esc(p.email)}</dd>
        <dt>Address</dt><dd>${esc([p.address_line, p.city, p.state, p.pincode].filter(Boolean).join(', '))}</dd>
        <dt>Emergency</dt><dd>${esc([p.emergency_name, p.emergency_relation, p.emergency_phone].filter(Boolean).join(' · '))}</dd>
        <dt>Reminders</dt><dd>${p.consent_comm ? 'Consented' : 'No'}</dd>
        <dt>Privacy</dt><dd>${p.privacy_ack ? 'Acknowledged' : '<b>Not acknowledged</b>'}</dd>
        <dt>Registered</dt><dd>${esc(fmtDate(p.created_at))}</dd>
      </dl></div><div id="ptabs"></div></div>`;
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
  t.push(['plans', `Panchakarma (${d.plans.length})`, b => {
    b.innerHTML = table(['Therapy', 'Progress', 'Instructions', 'Status'], d.plans.map(x =>
      `<tr><td>${esc(x.therapy)}</td><td>${x.done} / ${x.sessions_planned}</td><td>${esc(x.instructions)}</td><td>${badge(x.status)}</td></tr>`), 'No therapy plans.');
  }]);
  if (d.invoices) t.push(['bills', `Invoices (${d.invoices.length})`, b => {
    b.innerHTML = table(['Invoice', 'Date', 'Total ₹', 'Paid ₹', 'Status'], d.invoices.map(i =>
      `<tr class="link" data-h="#/invoice/${i.id}"><td>${esc(i.invoice_no)}</td><td>${esc(fmtDate(i.created_at))}</td><td class="num">${money(i.total)}</td><td class="num">${money(i.paid)}</td><td>${badge(i.status)}</td></tr>`), 'No invoices.');
    linkRows(b);
  }]);
  tabs($('#ptabs'), t);
}

function linkRows(el) { $$('tr[data-h]', el).forEach(tr => (tr.onclick = () => (location.hash = tr.dataset.h))); }

// ---------- appointments ----------
async function appointments(view, _id, params) {
  const doctors = (await api('staff.options')).filter(s => s.role === 'doctor');
  const docOpts = [['', 'Any doctor'], ...doctors.map(d => [d.id, d.name])];
  view.innerHTML = `<div class="bar"><h1>Appointments</h1>
      <input type="date" id="day" value="${esc(params.day || today())}"><select id="doc">${docOpts.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('')}</select>
      ${can('receptionist', 'doctor') ? '<button class="primary" id="book">Book appointment</button>' : ''}</div><div id="list"></div>`;
  const load = async () => {
    const rows = await api('appointments.list', { ...dayRange($('#day').value), doctor_id: $('#doc').value });
    $('#list').innerHTML = table(['Time', 'Patient', 'Doctor', 'Reason', 'Status', ''], rows.map(a => {
      const btns = [];
      if (can('receptionist') && a.status === 'booked') btns.push(`<button class="sm" data-s="arrived" data-id="${a.id}">Arrived</button>`);
      if (can('receptionist') && ['booked', 'arrived'].includes(a.status)) btns.push(`<button class="sm" data-s="no_show" data-id="${a.id}">No-show</button><button class="sm danger" data-s="cancelled" data-id="${a.id}">Cancel</button>`);
      if (can('doctor') && ['booked', 'arrived', 'in_consult'].includes(a.status)) btns.push(`<button class="sm primary" data-start="${a.id}" data-p="${esc(a.patient_id)}">${a.consultation_id ? 'Continue' : 'Consult'}</button>`);
      if (can('doctor') && a.consultation_id && a.status === 'done') btns.push(`<a class="btn sm" href="#/consult/${a.consultation_id}">View</a>`);
      return `<tr><td><b>${esc(fmtTime(a.starts_at))}</b></td><td><a href="#/patient/${esc(a.patient_id)}">${esc(fullName(a))}</a><div class="muted small">${esc(a.patient_code)} · ${esc(a.phone)}</div></td>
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
        ${field('starts_at', 'Date & time', 'datetime-local', { required: true, value: localDT() })}
        ${field('reason', 'Reason / complaint', 'text', { full: true })}
        ${field('walk_in', 'Walk-in: patient is here now (mark arrived)', 'checkbox', { full: true })}</div>`,
    async f => {
      if (!patient) throw new Error('Choose a patient');
      await api('appointments.create', { ...f, patient_id: patient.id, starts_at: new Date(f.starts_at).toISOString() });
      toast('Appointment booked');
      $('#day').value = f.starts_at.slice(0, 10);
      load();
    }, 'Book');
    patientPicker($('#pp', d), p => (patient = p), preset);
  };
  if ($('#book')) $('#book').onclick = act(openBook);
  await load();
  if (params.book && $('#book')) openBook();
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
      `<tr><td><b>${esc(fmtTime(a.starts_at))}</b></td><td>${esc(fullName(a))}<div class="muted small">${esc(a.patient_code)} · ${esc(age(a.dob))} ${esc(a.gender || '')}</div></td>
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
  const [d, meds, therapies] = await Promise.all([api('consult.get', { id }), api('medicines.list'), api('therapies.list')]);
  const c = d.consultation, p = d.patient, ro = !d.editable;
  const A = c.assessment || {};
  const medByName = new Map(meds.filter(m => m.active).map(m => [m.name.toLowerCase(), m]));
  const dis = ro ? ' disabled' : '';
  const rxRow = (r = {}) => `<tr data-mid="${esc(r.medicine_id || '')}">
      <td><input name="medicine_name" list="medlist" value="${esc(r.medicine_name)}" placeholder="Medicine"${dis}></td>
      <td><input name="dose" value="${esc(r.dose)}" placeholder="e.g. 2 tab"${dis}></td>
      <td><select name="frequency"${dis}>${FREQ.map(f => `<option${f === (r.frequency || '') ? ' selected' : ''}>${esc(f)}</option>`).join('')}</select></td>
      <td><input name="anupana" value="${esc(r.anupana)}" placeholder="warm water"${dis}></td>
      <td><input name="duration_days" type="number" min="0" value="${esc(r.duration_days)}"${dis}></td>
      <td><input name="qty" type="number" min="0" step="any" value="${esc(r.qty && Number(r.qty))}"${dis}></td>
      <td><input name="instructions" value="${esc(r.instructions)}"${dis}></td>
      <td class="no-print">${ro ? (r.dispensed_qty != null ? `<span class="small muted">${Number(r.dispensed_qty)} given</span>` : '') : '<button type="button" class="sm danger" data-del>✕</button>'}</td></tr>`;
  const planRow = (x = {}) => `<tr><td><select name="therapy_id"${dis}><option value="">Choose therapy…</option>${therapies.filter(t => t.active || t.id === x.therapy_id)
      .map(t => `<option value="${t.id}"${t.id === x.therapy_id ? ' selected' : ''}>${esc(t.name)}</option>`).join('')}</select></td>
      <td><input name="sessions_planned" type="number" min="1" value="${esc(x.sessions_planned || 7)}"${dis}></td>
      <td><input name="instructions" value="${esc(x.instructions)}" placeholder="oil, duration, notes"${dis}></td>
      <td class="no-print">${ro ? '' : '<button type="button" class="sm danger" data-del>✕</button>'}</td></tr>`;

  view.innerHTML = `<div class="bar"><h1>Consultation</h1>${badge(c.status)}<span class="muted">${esc(fmtDT(c.created_at))} · Dr ${esc(c.doctor)}</span>
      <button type="button" id="print">Print</button></div>
    <div class="print-only"><h2>AAS Ayurveda — ${esc(ME.branch_name)}</h2><p><b>${esc(fullName(p))}</b> · ${esc(p.patient_code)} · ${esc(age(p.dob))} ${esc(p.gender || '')} · ${esc(p.phone)}</p></div>
    <div class="two"><aside class="no-print">
      <div class="card pcard"><div class="name"><a href="#/patient/${esc(p.id)}">${esc(fullName(p))}</a></div>
        <div class="code">${esc(p.patient_code)}</div><div class="muted">${esc(age(p.dob))} ${esc(p.gender || '')} · ${esc(p.phone)}</div></div>
      <div class="card"><h3>Previous visits</h3><ul class="list-plain">${d.history.map(h =>
        `<li><a href="#/consult/${h.id}">${esc(fmtDate(h.created_at))}</a> ${h.status === 'draft' ? badge('draft') : ''}<br><span class="muted">${esc(h.diagnosis || h.chief_complaint || '—')} · ${esc(h.doctor)}</span></li>`).join('') || '<li class="muted">First visit</li>'}</ul></div>
      <div class="card"><h3>Active Panchakarma</h3><ul class="list-plain">${d.activePlans.map(x =>
        `<li>${esc(x.therapy)} <span class="muted">${x.done}/${x.sessions_planned}</span></li>`).join('') || '<li class="muted">None</li>'}</ul></div>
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
        <thead><tr><th>Medicine</th><th>Dose</th><th>Frequency</th><th>Anupana</th><th>Days</th><th>Qty</th><th>Instructions</th><th></th></tr></thead>
        <tbody>${(d.rx.length ? d.rx : ro ? [] : [{}]).map(rxRow).join('')}</tbody></table></div>
        ${ro ? '' : '<button type="button" class="sm" id="addrx">+ Add medicine</button> <span class="small muted">Qty is what the pharmacy dispenses.</span>'}
        <datalist id="medlist">${meds.filter(m => m.active).map(m => `<option value="${esc(m.name)}">${esc(m.form || '')} · stock ${Number(m.stock)}</option>`).join('')}</datalist></fieldset>
      <fieldset><legend>Panchakarma / therapy plan</legend><div class="tbl-wrap"><table class="lines" id="plans">
        <thead><tr><th>Therapy</th><th>Sessions</th><th>Instructions</th><th></th></tr></thead>
        <tbody>${d.plans.map(planRow).join('')}</tbody></table></div>
        ${ro ? '' : '<button type="button" class="sm" id="addplan">+ Add therapy</button>'}</fieldset>
      <fieldset><legend>Advice & follow-up</legend><div class="grid">
        ${field('advice', 'Pathya–Apathya (diet & lifestyle advice)', 'textarea', { value: c.advice, full: true, rows: 3, disabled: ro })}
        ${field('followup_date', 'Follow-up date', 'date', { value: ymd(c.followup_date), disabled: ro })}</div></fieldset>
      ${ro ? `<p class="muted small no-print">${c.status === 'final' ? 'Finalised — read only.' : 'Draft by another doctor — read only.'}</p>` : `<div class="actions sticky-actions">
        <button type="button" class="danger" id="discard">Discard draft</button>
        <button value="draft">Save draft</button><button class="primary" value="final">Finalise consultation</button></div>`}
    </form></div>`;

  $('#print').onclick = () => window.print();
  if (ro) return;
  const wireDel = () => $$('[data-del]', view).forEach(b => (b.onclick = () => b.closest('tr').remove()));
  wireDel();
  $('#addrx').onclick = () => { $('#rx tbody').insertAdjacentHTML('beforeend', rxRow()); wireDel(); };
  $('#addplan').onclick = () => { $('#plans tbody').insertAdjacentHTML('beforeend', planRow()); wireDel(); };
  // Picking a catalog medicine links it (for stock) and fills defaults.
  $('#rx').addEventListener('change', e => {
    if (e.target.name !== 'medicine_name') return;
    const m = medByName.get(e.target.value.trim().toLowerCase());
    e.target.closest('tr').dataset.mid = m ? m.id : '';
  });
  $('#discard').onclick = act(async () => {
    if (!confirm('Discard this draft consultation? This cannot be undone.')) return;
    await api('consult.discard', { id: c.id });
    toast('Draft discarded');
    location.hash = '#/opd';
  });
  const rowsOf = sel => $$(sel + ' tbody tr', view).map(tr => {
    const o = Object.fromEntries($$('input,select', tr).map(i => [i.name, i.value]));
    if (tr.dataset.mid) o.medicine_id = Number(tr.dataset.mid);
    return o;
  });
  bindSubmit($('#cf'), async (f, btn) => {
    const finalize = btn && btn.value === 'final';
    if (finalize && !confirm('Finalise? The consultation will be locked and sent to pharmacy / therapy.')) return;
    const assessment = {};
    for (const [k, v] of Object.entries(f)) if (k.startsWith('as:') && v !== '') assessment[k.slice(3)] = v;
    await api('consult.save', {
      id: c.id, finalize, assessment, rx: rowsOf('#rx'), plans: rowsOf('#plans'),
      chief_complaint: f.chief_complaint, history: f.history, diagnosis: f.diagnosis,
      treatment_plan: f.treatment_plan, advice: f.advice, followup_date: f.followup_date,
    });
    toast(finalize ? 'Consultation finalised' : 'Draft saved');
    if (finalize) route();
  });
}

// ---------- Panchakarma ----------
async function therapy(view) {
  const staff = await api('staff.options');
  const therapists = staff.filter(s => s.role === 'therapist');
  view.innerHTML = '<div class="bar"><h1>Panchakarma & therapies</h1></div><div id="t"></div>';
  tabs($('#t'), [
    ['sessions', 'Sessions', async b => {
      b.innerHTML = `<div class="bar"><input type="date" id="day" value="${today()}">${can('therapist') && ME.role === 'therapist' ? '<label class="check"><input type="checkbox" id="mine" checked> Only mine</label>' : ''}</div><div id="sl"></div>`;
      const load = async () => {
        let rows = await api('therapy.sessions', dayRange($('#day').value));
        if ($('#mine') && $('#mine').checked) rows = rows.filter(s => !s.therapist_id || s.therapist_id === ME.id);
        $('#sl').innerHTML = table(['Time', 'Patient', 'Therapy', 'Therapist', 'Notes', 'Status', ''], rows.map(s =>
          `<tr><td><b>${esc(fmtTime(s.scheduled_at))}</b></td><td>${esc(fullName(s))}<div class="muted small">${esc(s.patient_code)}</div></td>
           <td>${esc(s.therapy)}<div class="muted small">${esc(s.instructions)}</div></td><td>${esc(s.therapist || '—')}</td><td>${esc(s.notes)}</td><td>${badge(s.status)}</td>
           <td>${s.status === 'scheduled' && can('therapist', 'receptionist') ? `<div class="row-actions"><button class="sm primary" data-done="${s.id}">Done</button><button class="sm" data-st="missed" data-id="${s.id}">Missed</button><button class="sm danger" data-st="cancelled" data-id="${s.id}">Cancel</button></div>` : ''}</td></tr>`),
          'No sessions on this day.');
        $$('[data-done]', b).forEach(btn => (btn.onclick = () => modal('Complete session', field('notes', 'Session notes (oil used, patient response…)', 'textarea', { full: true, rows: 3 }),
          async f => { await api('therapy.setSession', { id: Number(btn.dataset.done), status: 'done', notes: f.notes }); toast('Session completed'); load(); }, 'Mark done')));
        $$('[data-st]', b).forEach(btn => (btn.onclick = act(async () => { await api('therapy.setSession', { id: Number(btn.dataset.id), status: btn.dataset.st }); load(); })));
      };
      $('#day').onchange = load;
      if ($('#mine')) $('#mine').onchange = load;
      await load();
    }],
    ['plans', 'Active plans', async b => {
      const plans = await api('therapy.plans');
      b.innerHTML = table(['Patient', 'Therapy', 'Progress', 'Instructions', 'Prescribed', ''], plans.map(x =>
        `<tr><td><a href="#/patient/${esc(x.patient_id)}">${esc(fullName(x))}</a><div class="muted small">${esc(x.patient_code)}</div></td><td>${esc(x.therapy)}</td>
         <td>${x.done} done · ${x.scheduled} booked / ${x.sessions_planned}</td><td>${esc(x.instructions)}</td><td>${esc(fmtDate(x.created_at))}</td>
         <td><div class="row-actions"><button class="sm primary" data-plan="${x.id}">Schedule</button>${can('doctor') ? `<button class="sm danger" data-cancel="${x.id}">Stop</button>` : ''}</div></td></tr>`),
        'No active therapy plans. Doctors add them from the consultation screen.');
      $$('[data-plan]', b).forEach(btn => (btn.onclick = () => modal('Schedule session', `<div class="grid">
          ${field('scheduled_at', 'Date & time', 'datetime-local', { required: true, value: localDT() })}
          ${field('therapist_id', 'Therapist', 'select', { options: [['', 'Assign later'], ...therapists.map(t => [t.id, t.name])], value: ME.role === 'therapist' ? ME.id : '' })}
          ${field('repeat', 'Book daily for how many days', 'number', { value: 1, min: 1 })}</div>`,
        async f => {
          const n = Math.max(1, Math.min(30, Number(f.repeat) || 1));
          const start = new Date(f.scheduled_at);
          for (let i = 0; i < n; i++) {
            const at = new Date(start); at.setDate(at.getDate() + i);
            await api('therapy.schedule', { plan_id: Number(btn.dataset.plan), scheduled_at: at.toISOString(), therapist_id: f.therapist_id });
          }
          toast(`${n} session${n > 1 ? 's' : ''} booked`);
          route();
        }, 'Book')));
      $$('[data-cancel]', b).forEach(btn => (btn.onclick = act(async () => {
        if (!confirm('Stop this therapy plan? Booked sessions stay on the calendar.')) return;
        await api('therapy.cancelPlan', { id: Number(btn.dataset.cancel) }); route();
      })));
    }],
  ]);
}

// ---------- pharmacy ----------
async function pharmacy(view, _id, params) {
  view.innerHTML = '<div class="bar"><h1>Pharmacy</h1></div><div id="t"></div>';
  tabs($('#t'), [
    ['dispense', 'To dispense', async b => {
      const rows = await api('pharmacy.pending');
      b.innerHTML = table(['Prescribed', 'Patient', 'Medicine', 'Dose', 'Left', 'Stock', ''], rows.map(r => {
        const left = Number(r.qty) - Number(r.dispensed_qty);
        return `<tr><td>${esc(fmtDT(r.consult_at))}<div class="muted small">Dr ${esc(r.doctor)}</div></td>
          <td><a href="#/patient/${esc(r.patient_id)}">${esc(fullName(r))}</a><div class="muted small">${esc(r.patient_code)}</div></td>
          <td><b>${esc(r.medicine_name)}</b>${r.medicine_id ? '' : '<div class="small muted">not in stock list</div>'}</td>
          <td>${esc([r.dose, r.frequency, r.anupana && 'with ' + r.anupana, r.duration_days && r.duration_days + ' days'].filter(Boolean).join(' · '))}</td>
          <td class="num">${left}</td><td class="num">${r.medicine_id ? Number(r.stock) + ' ' + esc(r.unit || '') : '—'}</td>
          <td><div class="row-actions"><input type="number" class="qty" min="0" step="any" value="${left}" data-for="${r.id}"><button class="sm primary" data-disp="${r.id}">Dispense</button></div></td></tr>`;
      }), 'Nothing waiting to be dispensed.');
      $$('[data-disp]', b).forEach(btn => (btn.onclick = act(async () => {
        await api('pharmacy.dispense', { id: Number(btn.dataset.disp), qty: $(`[data-for="${btn.dataset.disp}"]`, b).value });
        toast('Dispensed'); route();
      })));
    }],
    ['stock', 'Medicine stock', async b => {
      const meds = await api('medicines.list');
      b.innerHTML = `<div class="bar"><button class="primary" id="addmed">Add medicine</button></div>` +
        table(['Medicine', 'Form', 'Price ₹', 'Stock', 'Reorder at', 'Status', ''], meds.map(m =>
          `<tr><td><b>${esc(m.name)}</b></td><td>${esc(m.form)}</td><td class="num">${money(m.price)}</td>
           <td class="num">${Number(m.stock)} ${esc(m.unit || '')} ${Number(m.stock) <= Number(m.reorder_level) && m.active ? '<span class="badge b-unpaid">low</span>' : ''}</td>
           <td class="num">${Number(m.reorder_level)}</td><td>${badge(m.active ? 'active' : 'inactive')}</td>
           <td><div class="row-actions"><button class="sm" data-adj="${m.id}">Stock ±</button><button class="sm" data-edit="${m.id}">Edit</button></div></td></tr>`), 'No medicines yet. Add your stock list.');
      const edit = m => modal(m.id ? 'Edit medicine' : 'Add medicine', `<div class="grid">
          ${field('name', 'Name', 'text', { required: true, value: m.name, full: true })}
          ${field('form', 'Form', 'select', { value: m.form, options: ['', 'Churna', 'Vati / Gutika', 'Kashaya / Kwatha', 'Arishta / Asava', 'Ghrita', 'Taila', 'Avaleha / Lehya', 'Bhasma', 'Capsule', 'Syrup', 'Other'] })}
          ${field('unit', 'Unit', 'text', { value: m.unit, placeholder: 'tab, g, ml, bottle' })}
          ${field('price', 'Price per unit ₹', 'number', { value: m.price ?? 0, step: '0.01', min: 0 })}
          ${field('reorder_level', 'Reorder when stock ≤', 'number', { value: m.reorder_level ?? 0, step: 'any', min: 0 })}
          ${m.id ? field('active', 'Active', 'checkbox', { value: m.active }) : ''}</div>`,
        async f => { await api('medicines.save', { ...f, id: m.id }); toast('Saved'); route(); });
      $('#addmed').onclick = () => edit({});
      $$('[data-edit]', b).forEach(btn => (btn.onclick = () => edit(meds.find(m => m.id === Number(btn.dataset.edit)))));
      $$('[data-adj]', b).forEach(btn => (btn.onclick = () => modal('Adjust stock', `<div class="grid">
          ${field('delta', 'Quantity (+ received, − removed)', 'number', { required: true, step: 'any' })}
          ${field('reason', 'Reason', 'select', { required: true, options: ['', 'New stock received', 'Expired', 'Damaged', 'Stock count correction', 'Returned'] })}</div>`,
        async f => { await api('medicines.adjust', { id: Number(btn.dataset.adj), ...f }); toast('Stock updated'); route(); })));
    }],
  ], params.tab);
}

// ---------- billing ----------
async function billing(view) {
  view.innerHTML = `<div class="bar"><h1>Billing</h1><select id="st"><option value="">All</option><option value="unpaid">Unpaid</option><option value="partial">Partly paid</option><option value="paid">Paid</option><option value="void">Void</option></select>
    <a class="btn primary" href="#/invoice-new">New invoice</a></div><div id="list"></div>`;
  const load = async () => {
    const rows = await api('invoices.list', { status: $('#st').value });
    $('#list').innerHTML = table(['Invoice', 'Date', 'Patient', 'Total ₹', 'Paid ₹', 'Status'], rows.map(i =>
      `<tr class="link" data-h="#/invoice/${i.id}"><td><b>${esc(i.invoice_no)}</b></td><td>${esc(fmtDate(i.created_at))}</td><td>${esc(fullName(i))} <span class="muted">${esc(i.patient_code)}</span></td>
       <td class="num">${money(i.total)}</td><td class="num">${money(i.paid)}</td><td>${badge(i.status)}</td></tr>`), 'No invoices.');
    linkRows($('#list'));
  };
  $('#st').onchange = load;
  await load();
}

async function invoiceNew(view, _id, params) {
  const [meds, therapies, preset] = await Promise.all([api('medicines.list'), api('therapies.list'),
    params.patient ? api('patients.profile', { id: params.patient }).then(r => r.patient) : null]);
  const catalog = [['fee', 'Consultation fee', 0], ...therapies.filter(t => t.active).map(t => ['t' + t.id, t.name, t.price]),
    ...meds.filter(m => m.active).map(m => ['m' + m.id, m.name + (m.unit ? ` (per ${m.unit})` : ''), m.price])];
  let patient = null;
  view.innerHTML = `<div class="bar"><h1>New invoice</h1></div>
    <form><fieldset><legend>Patient</legend><div id="pp"></div></fieldset>
    <fieldset><legend>Items</legend>
      <div class="bar"><select id="quick"><option value="">+ Add from catalog…</option>
        <optgroup label="Services">${catalog.filter(c => c[0] === 'fee' || c[0][0] === 't').map(c => `<option value="${c[0]}">${esc(c[1])} — ${money(c[2])}</option>`).join('')}</optgroup>
        <optgroup label="Medicines">${catalog.filter(c => c[0][0] === 'm').map(c => `<option value="${c[0]}">${esc(c[1])} — ${money(c[2])}</option>`).join('')}</optgroup></select>
        <button type="button" class="sm" id="blank">+ Blank line</button></div>
      <div class="tbl-wrap"><table class="lines" id="items"><thead><tr><th>Description</th><th>Qty</th><th>Rate ₹</th><th class="num">Amount</th><th></th></tr></thead><tbody></tbody></table></div>
      <div class="totals"><div><span>Subtotal</span><span id="sub">₹0.00</span></div>
        <div><span>Discount ₹</span><input type="number" name="discount" min="0" step="0.01" value="0" class="qty"></div>
        <div class="grand"><span>Total</span><span id="tot">₹0.00</span></div></div></fieldset>
    <div class="actions"><a class="btn" href="#/billing">Cancel</a><button class="primary">Create invoice</button></div></form>`;
  patientPicker($('#pp'), p => (patient = p), preset);
  const tbody = $('#items tbody');
  const recalc = () => {
    let sub = 0;
    $$('tr', tbody).forEach(tr => {
      const amt = Number($('[name=qty]', tr).value) * Number($('[name=rate]', tr).value) || 0;
      $('.amt', tr).textContent = money(amt); sub += amt;
    });
    $('#sub').textContent = money(sub);
    $('#tot').textContent = money(sub - (Number($('[name=discount]', view).value) || 0));
  };
  const add = (desc = '', rate = '') => {
    tbody.insertAdjacentHTML('beforeend', `<tr><td><input name="desc" value="${esc(desc)}" required></td><td><input name="qty" type="number" min="0" step="any" value="1" required></td>
      <td><input name="rate" type="number" min="0" step="0.01" value="${esc(rate)}" required></td><td class="num amt"></td><td><button type="button" class="sm danger" data-del>✕</button></td></tr>`);
    const tr = tbody.lastElementChild;
    $('[data-del]', tr).onclick = () => { tr.remove(); recalc(); };
    recalc();
  };
  $('#quick').onchange = e => { const c = catalog.find(x => x[0] === e.target.value); if (c) add(c[1], Number(c[2])); e.target.value = ''; };
  $('#blank').onclick = () => add();
  view.addEventListener('input', recalc);
  bindSubmit($('form', view), async f => {
    if (!patient) throw new Error('Choose a patient');
    const items = $$('tr', tbody).map(tr => ({ desc: $('[name=desc]', tr).value, qty: $('[name=qty]', tr).value, rate: $('[name=rate]', tr).value }));
    const r = await api('invoices.create', { patient_id: patient.id, items, discount: f.discount });
    toast('Invoice ' + r.invoice_no + ' created');
    location.hash = '#/invoice/' + r.id;
  });
}

async function invoiceView(view, id) {
  const { invoice: i, payments } = await api('invoices.get', { id });
  const due = Number(i.total) - Number(i.paid);
  const sub = i.items.reduce((s, x) => s + x.qty * x.rate, 0);
  view.innerHTML = `<div class="bar"><h1>${esc(i.invoice_no)}</h1>${badge(i.status)}<button type="button" id="print">Print</button>
      ${ME.role === 'admin' && Number(i.paid) === 0 && i.status !== 'void' ? '<button type="button" class="danger" id="void">Void</button>' : ''}</div>
    <div class="card">
      <div class="bar"><div><h2>AAS Ayurveda — ${esc(i.branch_name)}</h2><div class="muted small">${esc(i.branch_address)} ${esc(i.branch_phone)}</div></div>
        <div><b>${esc(i.invoice_no)}</b><div class="muted small">${esc(fmtDT(i.created_at))}</div></div></div>
      <p><b>${esc(fullName(i))}</b> · ${esc(i.patient_code)} · ${esc(i.phone)}<br><span class="muted small">${esc([i.address_line, i.city].filter(Boolean).join(', '))}</span></p>
      <table><thead><tr><th>Description</th><th class="num">Qty</th><th class="num">Rate</th><th class="num">Amount</th></tr></thead><tbody>
        ${i.items.map(x => `<tr><td>${esc(x.desc)}</td><td class="num">${esc(x.qty)}</td><td class="num">${money(x.rate)}</td><td class="num">${money(x.qty * x.rate)}</td></tr>`).join('')}</tbody></table>
      <div class="totals"><div><span>Subtotal</span><span>${money(sub)}</span></div><div><span>Discount</span><span>− ${money(i.discount)}</span></div>
        <div class="grand"><span>Total</span><span>${money(i.total)}</span></div><div><span>Paid</span><span>${money(i.paid)}</span></div>
        <div><span>Balance due</span><b>${money(due)}</b></div></div></div>
    <h2 class="no-print">Payments</h2><div class="no-print">${table(['When', 'Mode', 'Reference', 'Received by', 'Amount ₹'], payments.map(p =>
      `<tr><td>${esc(fmtDT(p.received_at))}</td><td>${esc(p.mode.toUpperCase())}</td><td>${esc(p.reference)}</td><td>${esc(p.received_by_name)}</td><td class="num">${money(p.amount)}</td></tr>`), 'No payments yet.')}</div>
    ${['unpaid', 'partial'].includes(i.status) ? `<form class="card no-print"><h3>Record payment</h3><div class="grid">
      ${field('amount', 'Amount ₹', 'number', { required: true, value: due.toFixed(2), step: '0.01', min: 0.01 })}
      ${field('mode', 'Mode', 'select', { options: [['cash', 'Cash'], ['upi', 'UPI'], ['card', 'Card'], ['bank', 'Bank transfer']] })}
      ${field('reference', 'Reference / UTR', 'text')}</div><div class="actions"><button class="primary">Record payment</button></div></form>` : ''}`;
  $('#print').onclick = () => window.print();
  if ($('#void')) $('#void').onclick = act(async () => { if (confirm('Void this invoice?')) { await api('invoices.void', { id: i.id }); route(); } });
  if ($('form', view)) bindSubmit($('form', view), async f => { await api('invoices.pay', { id: i.id, ...f }); toast('Payment recorded'); route(); });
}

// ---------- admin ----------
async function admin(view) {
  view.innerHTML = '<div class="bar"><h1>Administration</h1></div><div id="t"></div>';
  const ROLE_OPTS = [['receptionist', 'Receptionist'], ['doctor', 'Doctor'], ['therapist', 'Therapist'], ['pharmacist', 'Pharmacist'], ['admin', 'Administrator']];
  tabs($('#t'), [
    ['staff', 'Staff', async b => {
      const [staff, branches] = await Promise.all([api('staff.list'), api('branches.list')]);
      b.innerHTML = '<div class="bar"><button class="primary" id="add">Add staff</button></div>' + table(['Name', 'Email', 'Role', 'Branch', 'Status', ''], staff.map(s =>
        `<tr><td><b>${esc(s.name)}</b><div class="muted small">${esc(s.phone)}</div></td><td>${esc(s.email)}</td><td>${esc(s.role)}</td><td>${esc(s.branch_name)}</td><td>${badge(s.active ? 'active' : 'inactive')}</td>
         <td><button class="sm" data-edit="${s.id}">Edit</button></td></tr>`));
      const edit = s => modal(s.id ? 'Edit staff' : 'Add staff', `<div class="grid">
          ${field('name', 'Full name', 'text', { required: true, value: s.name, full: true })}
          ${field('email', 'Email (login)', 'email', { required: true, value: s.email })}
          ${field('phone', 'Phone', 'tel', { value: s.phone })}
          ${field('role', 'Role', 'select', { value: s.role || 'receptionist', options: ROLE_OPTS })}
          ${field('branch_id', 'Branch', 'select', { value: s.branch_id || ME.branch_id, options: branches.map(x => [x.id, x.name]) })}
          ${field('password', s.id ? 'New password (leave blank to keep)' : 'Password (8+ characters)', 'password', { required: !s.id })}
          ${s.id ? field('active', 'Active (can log in)', 'checkbox', { value: s.active }) : ''}</div>`,
        async f => { if (!f.password) delete f.password; await api('staff.save', { ...f, id: s.id }); toast('Saved'); route(); });
      $('#add').onclick = () => edit({});
      $$('[data-edit]', b).forEach(btn => (btn.onclick = () => edit(staff.find(s => s.id === Number(btn.dataset.edit)))));
    }],
    ['branches', 'Branches', async b => {
      const branches = await api('branches.list');
      b.innerHTML = '<div class="bar"><button class="primary" id="add">Add branch</button><span class="muted small">Each user works in their own branch; change it under Staff.</span></div>' +
        table(['Code', 'Name', 'Address', 'Phone', 'Status', ''], branches.map(x =>
          `<tr><td><b>${esc(x.code)}</b></td><td>${esc(x.name)}</td><td>${esc(x.address)}</td><td>${esc(x.phone)}</td><td>${badge(x.active ? 'active' : 'inactive')}</td><td><button class="sm" data-edit="${x.id}">Edit</button></td></tr>`));
      const edit = x => modal(x.id ? 'Edit branch' : 'Add branch', `<div class="grid">
          ${field('name', 'Name', 'text', { required: true, value: x.name, full: true })}${field('code', 'Code', 'text', { required: true, value: x.code })}
          ${field('phone', 'Phone', 'tel', { value: x.phone })}${field('address', 'Address', 'textarea', { value: x.address, full: true })}
          ${x.id ? field('active', 'Active', 'checkbox', { value: x.active }) : ''}</div>`,
        async f => { await api('branches.save', { ...f, id: x.id }); toast('Saved'); route(); });
      $('#add').onclick = () => edit({});
      $$('[data-edit]', b).forEach(btn => (btn.onclick = () => edit(branches.find(x => x.id === Number(btn.dataset.edit)))));
    }],
    ['therapies', 'Therapy catalog', async b => {
      const list = await api('therapies.list');
      b.innerHTML = '<div class="bar"><button class="primary" id="add">Add therapy</button></div>' +
        table(['Therapy', 'Category', 'Minutes', 'Price ₹', 'Status', ''], list.map(t =>
          `<tr><td><b>${esc(t.name)}</b></td><td>${esc(t.category)}</td><td>${esc(t.duration_min)}</td><td class="num">${money(t.price)}</td><td>${badge(t.active ? 'active' : 'inactive')}</td><td><button class="sm" data-edit="${t.id}">Edit</button></td></tr>`));
      const edit = t => modal(t.id ? 'Edit therapy' : 'Add therapy', `<div class="grid">
          ${field('name', 'Name', 'text', { required: true, value: t.name, full: true })}
          ${field('category', 'Category', 'select', { value: t.category || 'panchakarma', options: [['panchakarma', 'Panchakarma'], ['purvakarma', 'Purvakarma'], ['allied', 'Allied / Keraliya']] })}
          ${field('duration_min', 'Duration (min)', 'number', { value: t.duration_min, min: 0 })}
          ${field('price', 'Price per session ₹', 'number', { value: t.price ?? 0, step: '0.01', min: 0 })}
          ${t.id ? field('active', 'Active', 'checkbox', { value: t.active }) : ''}</div>`,
        async f => { await api('therapies.save', { ...f, id: t.id }); toast('Saved'); route(); });
      $('#add').onclick = () => edit({});
      $$('[data-edit]', b).forEach(btn => (btn.onclick = () => edit(list.find(x => x.id === Number(btn.dataset.edit)))));
    }],
    ['audit', 'Audit log', async b => {
      const rows = await api('audit.list');
      b.innerHTML = table(['When', 'Who', 'Action', 'Record', 'Details'], rows.map(l =>
        `<tr><td class="small">${esc(fmtDT(l.at))}</td><td>${esc(l.staff_name || '—')}</td><td>${esc(l.action)}</td><td>${esc(l.entity)} <span class="muted small">${esc(l.entity_id)}</span></td>
         <td class="small muted">${esc(l.data ? JSON.stringify(l.data).slice(0, 160) : '')}</td></tr>`), 'No activity yet.');
    }],
  ]);
}

async function account(view) {
  view.innerHTML = `<div class="bar"><h1>My account</h1></div><div class="card"><dl class="kv"><dt>Name</dt><dd>${esc(ME.name)}</dd><dt>Email</dt><dd>${esc(ME.email)}</dd>
    <dt>Role</dt><dd>${esc(ME.role)}</dd><dt>Branch</dt><dd>${esc(ME.branch_name)}</dd></dl></div>
    <form class="card"><h3>Change password</h3><div class="grid">${field('current', 'Current password', 'password', { required: true })}${field('password', 'New password (8+)', 'password', { required: true })}</div>
    <div class="actions"><button class="primary">Change password</button></div></form>`;
  bindSubmit($('form', view), async f => { await api('auth.changePassword', f); toast('Password changed'); $('form', view).reset(); });
}

const ROUTES = {
  dashboard, patients, 'patient-new': v => patientForm(v), 'patient-edit': patientForm, patient: patientView,
  appointments, opd, consult, therapy, pharmacy, billing, 'invoice-new': invoiceNew, invoice: invoiceView, admin, account,
};
const ROUTE_NAV = { 'patient-new': 'patients', 'patient-edit': 'patients', patient: 'patients', consult: 'opd', 'invoice-new': 'billing', invoice: 'billing' };

boot().catch(e => { $('#app').innerHTML = `<div class="auth"><div class="error">${esc(e.message)}</div></div>`; });
