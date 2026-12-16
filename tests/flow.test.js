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
  assert.ok(Array.isArray(recProfile.consultations), 'reception sees everything, including consultations');
  assert.equal((await ok('patients.profile', { id: p.id }, doc)).consultations.length, 1);

  // next appointment set during the consultation: kept on draft save, booked only on finalise
  const nc = await ok('consult.start', { patient_id: p.id }, doc);
  const nextAt = '2027-02-10T05:30:00.000Z'; // 11:00 IST
  const before = (await ok('patients.profile', { id: p.id }, doc)).appointments.length;
  await ok('consult.save', { id: nc.id, diagnosis: 'Review', next_at: nextAt }, doc);
  assert.equal((await ok('patients.profile', { id: p.id }, doc)).appointments.length, before, 'draft does not book');
  const fin = await ok('consult.save', { id: nc.id, diagnosis: 'Review', next_at: nextAt, finalize: true }, doc);
  assert.equal(new Date(fin.next_appointment.starts_at).toISOString(), nextAt);
  const prof = await ok('patients.profile', { id: p.id }, doc);
  assert.equal(prof.appointments.length, before + 1);
  assert.equal(prof.appointments[0].status, 'booked');
  assert.equal(prof.appointments[0].reason, 'Follow-up');
  const saved = (await ok('consult.get', { id: nc.id }, doc)).consultation;
  assert.equal(saved.next_appointment_id, fin.next_appointment.id);
  assert.ok(Math.abs(new Date(saved.followup_date) - new Date('2027-02-10T00:00:00Z')) <= 864e5, 'follow-up date filled from next appointment');
  assert.equal((await call('consult.save', { id: nc.id, next_at: 'nonsense' }, doc)).status, 400);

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
  // the demo bug: a patient with no phone/name must show in the default list and every day list
  assert.ok((await ok('patients.search', {}, rec)).some(x => x.id === blank.id), 'default list shows blank patient');
  assert.ok((await ok('appointments.list', day(), rec)).some(x => x.patient_id === blank.id), 'appointments list shows blank patient');
  assert.ok((await ok('opd.queue', day(), doc)).queue.some(x => x.patient_id === blank.id), 'OPD queue shows blank patient');
  // clearing a member's name keeps the old one instead of crashing on NOT NULL
  const recId = (await ok('auth.me', {}, rec)).id;
  await ok('staff.save', { id: recId, name: '' }, admin);
  assert.equal((await ok('staff.list', {}, admin)).find(s => s.id === recId).name, 'receptionist');
  assert.equal((await call('patients.delete', { id: blank.id }, rec)).status, 403);
  assert.deepEqual(await ok('patients.delete', { id: blank.id }, admin), { consultations: 1, appointments: 1 });
  assert.equal((await call('patients.profile', { id: blank.id }, rec)).status, 404);

  // therapy: doctor schedules 3 daily sessions for a therapist; therapist sees only their own and no patient records
  const [{ id: th1 }, { id: th2 }] = [await ok('staff.save', { username: 'th1', role: 'therapist', password: '1234' }, admin),
    await ok('staff.save', { username: 'th2', role: 'therapist', password: '1234' }, admin)];
  const th = await login('th1');
  const at = new Date(Date.now() + 864e5); // tomorrow, so it also shows in reminders
  assert.equal((await call('therapy.create', { patient_id: p.id, therapy: 'Shirodhara', starts_at: at.toISOString(), therapist_id: th1 }, rec)).status, 403, 'reception cannot schedule');
  assert.equal((await call('therapy.create', { patient_id: p.id, therapy: 'Abhyanga', starts_at: at.toISOString(), therapist_id: (await ok('auth.me', {}, doc)).id }, doc)).status, 400, 'must be a therapist');
  assert.equal((await ok('therapy.create', { patient_id: p.id, therapy: 'Shirodhara', starts_at: at.toISOString(), sessions: 3, every: 1, duration_min: 45, therapist_id: th1 }, doc)).count, 3);
  const alt = await ok('therapy.create', { patient_id: p.id, therapy: 'Nasya', starts_at: '2027-01-01T05:00:00.000Z', sessions: 3, every: 2 }, doc);
  assert.equal(alt.count, 3);
  const nasya = (await ok('therapy.list', { patient_id: p.id }, doc)).filter(t => t.therapy === 'Nasya').map(t => new Date(t.starts_at).toISOString().slice(0, 10));
  assert.deepEqual(nasya, ['2027-01-01', '2027-01-03', '2027-01-05'], 'alternate days');
  assert.equal((await call('therapy.create', { patient_id: p.id, starts_at: at.toISOString(), every: 0.5 }, doc)).status, 400);
  await ok('therapy.create', { patient_id: p.id, therapy: 'Basti', starts_at: at.toISOString(), therapist_id: th2 }, doc);
  const wide = { from: new Date(Date.now() - 864e5).toISOString(), to: new Date(Date.now() + 5 * 864e5).toISOString() };
  const mineT = await ok('therapy.list', wide, th);
  assert.deepEqual(mineT.map(t => t.therapy), ['Shirodhara', 'Shirodhara', 'Shirodhara'], 'therapist sees only own sessions');
  assert.equal((await ok('therapy.list', wide, rec)).length, 4, 'reception sees all');
  for (const op of ['patients.search', 'patients.profile', 'appointments.list', 'consult.get'])
    assert.equal((await call(op, { id: p.id, ...wide }, th)).status, 403, op + ' closed to therapist');
  const basti = (await ok('therapy.list', wide, rec)).find(t => t.therapy === 'Basti');
  assert.equal((await call('therapy.setStatus', { id: basti.id, status: 'done' }, th)).status, 404, 'not their session');
  await ok('therapy.setStatus', { id: mineT[0].id, status: 'done' }, th);
  assert.equal((await call('therapy.setStatus', { id: mineT[1].id, status: 'cancelled' }, th)).status, 403);
  await ok('therapy.update', { id: basti.id, therapist_id: th1 }, doc);
  assert.equal((await ok('therapy.list', wide, th)).length, 4, 'reassigned → now visible to th1');
  assert.equal((await ok('patients.profile', { id: p.id }, rec)).therapies.length, 7);
  const tomorrow = { from: new Date(at.getTime() - 36e5).toISOString(), to: new Date(at.getTime() + 36e5).toISOString() };
  const rem = await ok('reminders', tomorrow, rec);
  assert.deepEqual(rem.map(r => r.kind).sort(), ['therapy'], 'Basti only; Shirodhara day 1 is done');
  // doctor has admin access
  assert.ok((await ok('patients.search', {}, doc)).length > 0);
  // ...but the Admin page (members, audit log) is admins only
  for (const op of ['audit.list', 'staff.list', 'staff.save']) assert.equal((await call(op, { username: 'zz', password: 'x' }, doc)).status, 403, op + ' admin only');

  // single clinic: branch endpoints are gone and a member cannot be moved to another branch
  assert.equal((await call('branches.save', { name: 'B2', code: 'B2' }, admin)).status, 404);
  const sqlDirect = require('../lib/db').db(); // same single connection the app uses (local test DB allows one)
  const [{ id: b2 }] = await sqlDirect`insert into branches (name, code) values ('Old second branch', 'B2') returning id`;
  await ok('staff.save', { id: recId, branch_id: b2 }, admin);
  assert.notEqual((await ok('staff.list', {}, admin)).find(s => s.id === recId).branch_id, b2, 'branch_id ignored');
  // a second branch made earlier (old Branches tab) gets folded into the main one on startup, nothing deleted
  const [{ id: orphanStaff }] = await sqlDirect`insert into staff (branch_id, name, username, role, password_hash) values (${b2}, 'Old', 'old2', 'doctor', 'x') returning id`;
  const [{ id: orphanPt }] = await sqlDirect`insert into patients (branch_id, first_name) values (${b2}, 'Hidden') returning id`;
  await sqlDirect.unsafe(require('../lib/schema'));
  const [{ n }] = await sqlDirect`select count(*)::int n from patients where branch_id = ${b2} or id = ${orphanPt} and branch_id = ${b2}`;
  assert.equal(n, 0, 'orphan patient moved to main branch');
  assert.ok((await ok('patients.search', { q: 'Hidden' }, rec)).some(x => x.id === orphanPt), 'now visible');
  assert.equal((await sqlDirect`select branch_id from staff where id = ${orphanStaff}`)[0].branch_id, (await ok('auth.me', {}, rec)).branch_id);


  const dash = await ok('dashboard', day(), admin);
  assert.equal(dash.new_patients, 3); // blank one deleted, 'Hidden' folded in from the old branch
  assert.ok((await ok('audit.list', {}, admin)).length > 8);
  assert.equal((await call('audit.list', {}, rec)).status, 403);
  // admin cannot lock themselves out
  const me = await ok('auth.me', {}, admin);
  assert.equal((await call('staff.save', { id: me.id, active: false }, admin)).status, 400);
  process.exit(0); // close the pooled DB connection
});
