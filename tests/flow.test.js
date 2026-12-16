// End-to-end clinic flow against a real, EMPTY Postgres (DATABASE_URL).
// Local: run `node node_modules/@electric-sql/pglite-socket/dist/scripts/server.js --port=54329`
// then DATABASE_URL=postgres://postgres:postgres@127.0.0.1:54329/postgres SESSION_SECRET=... npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const handler = require('../api/main');

process.env.SESSION_SECRET ||= 'x'.repeat(40);

function call(op, args = {}, cookie = '') {
  return new Promise((resolve, reject) => {
    const res = {
      headers: {}, code: 200,
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
      status(c) { this.code = c; return this; },
      json(body) { resolve({ status: this.code, body, cookie: (this.headers['set-cookie'] || '').split(';')[0] }); },
    };
    handler({ method: 'POST', headers: { 'content-type': 'application/json', host: 'localhost', cookie }, body: { op, args } }, res).catch(reject);
  });
}
async function ok(op, args, cookie) {
  const r = await call(op, args, cookie);
  assert.equal(r.status, 200, `${op} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
const login = async (username, password = '1234') => (await call('auth.login', { username, password })).cookie;
const day = () => ({ from: new Date(Date.now() - 864e5).toISOString(), to: new Date(Date.now() + 864e5).toISOString() });

test('full clinic flow', async () => {
  assert.equal((await ok('setup.status')).needsSetup, true, 'database must be empty');
  await ok('setup.init', { username: 'Admin', password: '1234' });
  assert.equal((await call('setup.init', { username: 'x', password: 'x' })).status, 403);
  assert.equal((await call('auth.login', { username: 'admin', password: 'wrong' })).status, 401);
  const admin = await login('admin');
  assert.equal((await call('patients.search', {})).status, 401, 'no cookie → 401');

  for (const role of ['receptionist', 'doctor'])
    await ok('staff.save', { name: role, username: role, role, password: '1234' }, admin);
  assert.equal((await call('staff.save', { name: 'x', username: 'x', role: 'pharmacist', password: '1' }, admin)).status, 400, 'removed role rejected');
  const [rec, doc] = await Promise.all(['receptionist', 'doctor'].map(r => login(r)));

  // reception registers + books
  const blank = await ok('patients.create', {}, rec); // every field optional
  assert.match(blank.patient_code, /^AAS-/);
  await ok('appointments.create', { patient_id: blank.id }, rec); // time defaults to now
  const p = await ok('patients.create', { first_name: 'Asha', last_name: 'Verma', phone: '9800000001', privacy_ack: true, gender: 'female', dob: '1990-04-12' }, rec);
  assert.match(p.patient_code, /^AAS-\d+$/);
  assert.equal((await call('patients.create', { first_name: 'asha', phone: '9800000001', privacy_ack: true }, rec)).status, 409, 'duplicate warning');
  assert.equal((await ok('patients.search', { q: 'verma' }, rec)).length, 1);
  const appt = await ok('appointments.create', { patient_id: p.id, starts_at: new Date().toISOString(), reason: 'Joint pain' }, rec);
  await ok('appointments.setStatus', { id: appt.id, status: 'arrived' }, rec);

  // clinical separation
  assert.equal((await call('opd.queue', day(), rec)).status, 403);
  assert.equal((await call('consult.start', { patient_id: p.id }, rec)).status, 403);

  // doctor consults
  const q = await ok('opd.queue', day(), doc);
  assert.equal(q.queue.length, 2); // Asha + the blank walk-in
  const c = await ok('consult.start', { patient_id: p.id, appointment_id: appt.id }, doc);
  assert.equal((await ok('consult.start', { patient_id: p.id, appointment_id: appt.id }, doc)).id, c.id, 'idempotent');
  const base = { id: c.id, chief_complaint: 'Knee pain', assessment: { 'prakriti.type': 'Vata-Pitta', 'agni.type': 'Mandagni' },
    rx: [{ medicine_name: 'Yogaraja Guggulu', dose: '2 tab', frequency: 'BD – twice daily', duration_days: 15 }] };
  await ok('consult.save', base, doc);
  await ok('consult.save', { ...base, diagnosis: 'Sandhigata Vata', finalize: true }, doc);
  assert.equal((await call('consult.save', { ...base, diagnosis: 'x' }, doc)).status, 400, 'final is locked');
  const got = await ok('consult.get', { id: c.id }, doc);
  assert.equal(got.consultation.assessment['agni.type'], 'Mandagni');
  assert.equal(got.editable, false);
  assert.equal(got.rx[0].medicine_name, 'Yogaraja Guggulu');

  // Prakriti carries forward to the next visit
  const c2 = await ok('consult.start', { patient_id: p.id }, doc);
  assert.deepEqual((await ok('consult.get', { id: c2.id }, doc)).consultation.assessment, { 'prakriti.type': 'Vata-Pitta' });
  await ok('consult.discard', { id: c2.id }, doc);

  // role-shaped profile
  const recProfile = await ok('patients.profile', { id: p.id }, rec);
  assert.equal(recProfile.consultations, undefined, 'reception never sees clinical notes');
  assert.equal((await ok('patients.profile', { id: p.id }, doc)).consultations.length, 1);

  // follow-ups: overdue visit shows up, then drops off once the patient is booked again
  const td = new Date().toISOString().slice(0, 10);
  const back = d => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);
  const fp = await ok('patients.create', { first_name: 'Gopal', phone: '9833333333' }, rec);
  const fc = await ok('consult.start', { patient_id: fp.id }, doc);
  await ok('consult.save', { id: fc.id, diagnosis: 'Amlapitta', followup_date: back(-2), finalize: true }, doc);
  const far = await ok('consult.start', { patient_id: blank.id }, doc);
  await ok('consult.save', { id: far.id, followup_date: back(30), finalize: true }, doc);
  let fu = await ok('followups', { today: td }, rec);
  assert.deepEqual(fu.map(f => [f.patient_code, f.days, f.diagnosis]), [[fp.patient_code, -2, 'Amlapitta']], 'only the due one, 30 days out is hidden');
  assert.equal(fu[0].followup_date, back(-2));
  assert.equal((await call('followups', { today: 'x' }, rec)).status, 400);
  await ok('appointments.create', { patient_id: fp.id, reason: 'Follow-up' }, rec);
  fu = await ok('followups', { today: td }, rec);
  assert.equal(fu.length, 0, 'booked → off the list');

  // search finds a patient with no name/phone; delete is admin-only and takes their records with it
  assert.ok((await ok('patients.search', { q: blank.patient_code }, rec)).some(x => x.id === blank.id));
  assert.equal((await call('patients.delete', { id: blank.id }, rec)).status, 403);
  assert.deepEqual(await ok('patients.delete', { id: blank.id }, admin), { consultations: 1, appointments: 1 });
  assert.equal((await call('patients.profile', { id: blank.id }, rec)).status, 404);


  const dash = await ok('dashboard', day(), admin);
  assert.equal(dash.new_patients, 2); // blank one was deleted
  assert.ok((await ok('audit.list', {}, admin)).length > 8);
  assert.equal((await call('audit.list', {}, rec)).status, 403);
  // admin cannot lock themselves out
  const me = await ok('auth.me', {}, admin);
  assert.equal((await call('staff.save', { id: me.id, active: false }, admin)).status, 400);
  process.exit(0); // close the pooled DB connection
});
