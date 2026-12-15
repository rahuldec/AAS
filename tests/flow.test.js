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
const login = async (email, password = 'password123') => (await call('auth.login', { email, password })).cookie;
const day = () => ({ from: new Date(Date.now() - 864e5).toISOString(), to: new Date(Date.now() + 864e5).toISOString() });

test('full clinic flow', async () => {
  assert.equal((await ok('setup.status')).needsSetup, true, 'database must be empty');
  await ok('setup.init', { branch_name: 'Main', name: 'Admin', email: 'admin@aas.test', password: 'password123' });
  assert.equal((await call('setup.init', { branch_name: 'X', name: 'X', email: 'x@aas.test', password: 'password123' })).status, 403);
  assert.equal((await call('auth.login', { email: 'admin@aas.test', password: 'wrong-pass' })).status, 401);
  const admin = await login('admin@aas.test');
  assert.equal((await call('patients.search', {})).status, 401, 'no cookie → 401');

  for (const role of ['receptionist', 'doctor', 'therapist', 'pharmacist'])
    await ok('staff.save', { name: role, email: `${role}@aas.test`, role, password: 'password123' }, admin);
  const [rec, doc, ther, pharm] = await Promise.all(['receptionist', 'doctor', 'therapist', 'pharmacist'].map(r => login(`${r}@aas.test`)));
  const staff = await ok('staff.options', {}, rec);
  const therapist = staff.find(s => s.role === 'therapist');

  // reception registers + books
  assert.equal((await call('patients.create', { first_name: 'Asha', phone: '9800000001' }, rec)).status, 400, 'privacy ack required');
  const p = await ok('patients.create', { first_name: 'Asha', last_name: 'Verma', phone: '9800000001', privacy_ack: true, gender: 'female', dob: '1990-04-12' }, rec);
  assert.match(p.patient_code, /^AAS-\d+$/);
  assert.equal((await call('patients.create', { first_name: 'asha', phone: '9800000001', privacy_ack: true }, rec)).status, 409, 'duplicate warning');
  assert.equal((await ok('patients.search', { q: 'verma' }, rec)).length, 1);
  const appt = await ok('appointments.create', { patient_id: p.id, starts_at: new Date().toISOString(), reason: 'Joint pain' }, rec);
  await ok('appointments.setStatus', { id: appt.id, status: 'arrived' }, rec);

  // clinical separation
  assert.equal((await call('opd.queue', day(), rec)).status, 403);
  assert.equal((await call('consult.start', { patient_id: p.id }, ther)).status, 403);

  // pharmacy stock, therapy catalog
  const med = await ok('medicines.save', { name: 'Yogaraja Guggulu', form: 'Vati / Gutika', unit: 'tab', price: 5, reorder_level: 10 }, pharm);
  await ok('medicines.adjust', { id: med.id, delta: 100, reason: 'New stock received' }, pharm);
  const basti = (await ok('therapies.list', {}, doc)).find(t => t.name.startsWith('Anuvasana'));

  // doctor consults
  const q = await ok('opd.queue', day(), doc);
  assert.equal(q.queue.length, 1);
  const c = await ok('consult.start', { patient_id: p.id, appointment_id: appt.id }, doc);
  assert.equal((await ok('consult.start', { patient_id: p.id, appointment_id: appt.id }, doc)).id, c.id, 'idempotent');
  const base = { id: c.id, chief_complaint: 'Knee pain', assessment: { 'prakriti.type': 'Vata-Pitta', 'agni.type': 'Mandagni' },
    rx: [{ medicine_id: med.id, medicine_name: 'Yogaraja Guggulu', dose: '2 tab', frequency: 'BD – twice daily', qty: 30 }],
    plans: [{ therapy_id: basti.id, sessions_planned: 2 }] };
  await ok('consult.save', base, doc);
  assert.equal((await call('consult.save', { ...base, finalize: true }, doc)).status, 400, 'diagnosis required');
  await ok('consult.save', { ...base, diagnosis: 'Sandhigata Vata', finalize: true }, doc);
  assert.equal((await call('consult.save', { ...base, diagnosis: 'x' }, doc)).status, 400, 'final is locked');
  const got = await ok('consult.get', { id: c.id }, doc);
  assert.equal(got.consultation.assessment['agni.type'], 'Mandagni');
  assert.equal(got.editable, false);

  // Prakriti carries forward to the next visit
  const c2 = await ok('consult.start', { patient_id: p.id }, doc);
  assert.deepEqual((await ok('consult.get', { id: c2.id }, doc)).consultation.assessment, { 'prakriti.type': 'Vata-Pitta' });
  await ok('consult.discard', { id: c2.id }, doc);

  // role-shaped profile
  const recProfile = await ok('patients.profile', { id: p.id }, rec);
  assert.equal(recProfile.consultations, undefined, 'reception never sees clinical notes');
  assert.equal((await ok('patients.profile', { id: p.id }, doc)).consultations.length, 1);

  // pharmacy dispenses
  const pending = await ok('pharmacy.pending', {}, pharm);
  assert.equal(pending.length, 1);
  assert.equal((await call('pharmacy.dispense', { id: pending[0].id, qty: 31 }, pharm)).status, 400);
  await ok('pharmacy.dispense', { id: pending[0].id, qty: 30 }, pharm);
  assert.equal(Number((await ok('medicines.list', {}, pharm))[0].stock), 70);
  assert.equal((await ok('pharmacy.pending', {}, pharm)).length, 0);

  // Panchakarma sessions complete the plan
  const [plan] = await ok('therapy.plans', {}, rec);
  for (let i = 0; i < 2; i++) await ok('therapy.schedule', { plan_id: plan.id, scheduled_at: new Date().toISOString(), therapist_id: therapist.id }, rec);
  for (const s of await ok('therapy.sessions', day(), ther)) await ok('therapy.setSession', { id: s.id, status: 'done', notes: 'ok' }, ther);
  assert.equal((await ok('therapy.plans', {}, rec)).length, 0, 'plan completed');

  // billing
  assert.equal((await call('invoices.create', { patient_id: p.id, items: [] }, rec)).status, 400);
  const inv = await ok('invoices.create', { patient_id: p.id, discount: 50, items: [{ desc: 'Consultation', qty: 1, rate: 500 }, { desc: 'Yogaraja Guggulu', qty: 30, rate: 5 }] }, rec);
  let { invoice } = await ok('invoices.get', { id: inv.id }, rec);
  assert.equal(Number(invoice.total), 600);
  assert.equal((await call('invoices.pay', { id: inv.id, amount: 700, mode: 'cash' }, rec)).status, 400, 'overpay blocked');
  await ok('invoices.pay', { id: inv.id, amount: 200, mode: 'upi' }, rec);
  await ok('invoices.pay', { id: inv.id, amount: 400, mode: 'cash' }, rec);
  ({ invoice } = await ok('invoices.get', { id: inv.id }, rec));
  assert.equal(invoice.status, 'paid');
  assert.equal((await call('invoices.void', { id: inv.id }, admin)).status, 400, 'paid invoice cannot be voided');

  const dash = await ok('dashboard', day(), admin);
  assert.equal(Number(dash.collected), 600);
  assert.ok((await ok('audit.list', {}, admin)).length > 15);
  assert.equal((await call('audit.list', {}, rec)).status, 403);
  // admin cannot lock themselves out
  const me = await ok('auth.me', {}, admin);
  assert.equal((await call('staff.save', { id: me.id, active: false }, admin)).status, 400);
  process.exit(0); // close the pooled DB connection
});
