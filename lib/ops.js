// Every API operation, keyed by name. api/main.js checks login + roles
// before calling fn({ sql, me, req, res }, args). Admin passes every role
// check. All data queries are scoped to the caller's branch (me.branch_id).

const { hashPassword, verifyPassword, signSession, sessionCookie, SESSION_HOURS } = require('./auth');

const ROLES = ['admin', 'receptionist', 'doctor', 'therapist', 'pharmacist'];
const CLINICAL = ['doctor']; // consultations: doctors (and admin) only

function fail(message, status = 400) { throw Object.assign(new Error(message), { status }); }
function need(v, message) { if (v === undefined || v === null || String(v).trim() === '') fail(message); return v; }
function pick(a, cols) {
  const o = {};
  for (const c of cols) if (a[c] !== undefined) o[c] = a[c] === '' ? null : a[c];
  return o;
}
const num = v => (v === '' || v == null ? null : Number(v));
const PHONE = /^[0-9+\- ]{7,15}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function audit(sql, me, action, entity, id, data) {
  await sql`insert into audit_log (staff_id, branch_id, action, entity, entity_id, data)
            values (${me ? me.id : null}, ${me ? me.branch_id : null}, ${action}, ${entity},
                    ${id == null ? null : String(id)}, ${data ? sql.json(data) : null})`;
}

async function patientInBranch(sql, me, id) {
  const [p] = await sql`select id from patients where id = ${need(id, 'Patient is required')} and branch_id = ${me.branch_id}`;
  if (!p) fail('Patient not found', 404);
}

async function staffInBranch(sql, me, id, role) {
  if (!id) return null;
  const [s] = await sql`select id from staff where id = ${id} and branch_id = ${me.branch_id} and role = ${role} and active`;
  if (!s) fail(`Selected ${role} not found in this branch`);
  return s.id;
}

const SEED_THERAPIES = [
  ['Vamana (therapeutic emesis)', 'panchakarma', 120],
  ['Virechana (purgation)', 'panchakarma', 120],
  ['Niruha Basti (decoction enema)', 'panchakarma', 60],
  ['Anuvasana Basti (oil enema)', 'panchakarma', 45],
  ['Nasya (nasal therapy)', 'panchakarma', 30],
  ['Raktamokshana (bloodletting)', 'panchakarma', 45],
  ['Snehapana (internal oleation)', 'purvakarma', 30],
  ['Abhyanga (oil massage)', 'purvakarma', 45],
  ['Swedana (steam therapy)', 'purvakarma', 20],
  ['Shirodhara', 'allied', 45],
  ['Kati Basti', 'allied', 40],
  ['Janu Basti', 'allied', 40],
  ['Udvartana (powder massage)', 'allied', 45],
  ['Pizhichil', 'allied', 60],
  ['Njavarakizhi', 'allied', 60],
];

const PATIENT_COLS = ['first_name', 'last_name', 'dob', 'gender', 'phone', 'email', 'address_line', 'city', 'state',
  'pincode', 'emergency_name', 'emergency_phone', 'emergency_relation', 'consent_comm', 'privacy_ack', 'status'];

function checkPatient(p, creating) {
  if (creating || p.first_name !== undefined) need(p.first_name, 'First name is required');
  if (creating || p.phone !== undefined) if (!PHONE.test(String(p.phone || ''))) fail('Enter a valid phone number');
  if (p.emergency_phone && !PHONE.test(p.emergency_phone)) fail('Enter a valid emergency phone number');
  if (p.email && !EMAIL.test(p.email)) fail('Enter a valid email');
  if (creating && !p.privacy_ack) fail('Patient must acknowledge the privacy notice');
}

module.exports = {
  // ---------- setup & login ----------
  'setup.status': {
    roles: 'public',
    fn: async ({ sql }) => {
      const [{ n }] = await sql`select count(*)::int n from staff`;
      return { needsSetup: n === 0 };
    },
  },

  'setup.init': {
    roles: 'public',
    fn: async ({ sql }, a) => {
      need(a.branch_name, 'Clinic name is required');
      need(a.name, 'Your name is required');
      if (!EMAIL.test(a.email || '')) fail('Enter a valid email');
      if (String(a.password || '').length < 8) fail('Password must be at least 8 characters');
      return sql.begin(async tx => {
        await tx`select pg_advisory_xact_lock(4242)`;
        const [{ n }] = await tx`select count(*)::int n from staff`;
        if (n > 0) fail('Setup is already done', 403);
        const [b] = await tx`insert into branches (name, code, address, phone)
          values (${a.branch_name}, ${a.branch_code || 'MAIN'}, ${a.branch_address || null}, ${a.branch_phone || null}) returning id`;
        const [s] = await tx`insert into staff (branch_id, name, email, role, password_hash)
          values (${b.id}, ${a.name}, ${a.email.toLowerCase().trim()}, 'admin', ${hashPassword(a.password)}) returning id`;
        for (const [name, category, mins] of SEED_THERAPIES)
          await tx`insert into therapies (branch_id, name, category, duration_min) values (${b.id}, ${name}, ${category}, ${mins})`;
        await audit(tx, { id: s.id, branch_id: b.id }, 'setup', 'branch', b.id);
        return { ok: true };
      });
    },
  },

  'auth.login': {
    roles: 'public',
    fn: async ({ sql, req, res }, a) => {
      const [s] = await sql`select id, branch_id, password_hash from staff where email = ${String(a.email || '').toLowerCase().trim()} and active`;
      if (!s || !verifyPassword(a.password, s.password_hash)) fail('Wrong email or password', 401);
      res.setHeader('Set-Cookie', sessionCookie(req, signSession(s.id), SESSION_HOURS * 3600));
      await audit(sql, s, 'login', 'staff', s.id);
      return { ok: true };
    },
  },

  'auth.logout': {
    roles: 'any',
    fn: async ({ req, res }) => { res.setHeader('Set-Cookie', sessionCookie(req, '', 0)); return { ok: true }; },
  },

  'auth.me': {
    roles: 'any',
    fn: async ({ me }) => ({ id: me.id, name: me.name, email: me.email, role: me.role, branch_id: me.branch_id, branch_name: me.branch_name }),
  },

  'auth.changePassword': {
    roles: 'any',
    fn: async ({ sql, me }, a) => {
      if (!verifyPassword(a.current, me.password_hash)) fail('Current password is wrong');
      if (String(a.password || '').length < 8) fail('New password must be at least 8 characters');
      await sql`update staff set password_hash = ${hashPassword(a.password)} where id = ${me.id}`;
      await audit(sql, me, 'change_password', 'staff', me.id);
    },
  },

  // ---------- dashboard ----------
  'dashboard': {
    roles: 'any',
    fn: async ({ sql, me }, a) => {
      const b = me.branch_id, from = need(a.from, 'from'), to = need(a.to, 'to');
      const [d] = await sql`select
        (select count(*)::int from appointments where branch_id = ${b} and starts_at between ${from} and ${to} and status <> 'cancelled') appointments,
        (select count(*)::int from appointments where branch_id = ${b} and starts_at between ${from} and ${to} and status in ('booked','arrived')) waiting,
        (select count(*)::int from therapy_sessions ts join therapy_plans tp on tp.id = ts.plan_id where tp.branch_id = ${b} and ts.scheduled_at between ${from} and ${to}) sessions,
        (select count(*)::int from prescriptions rx join consultations c on c.id = rx.consultation_id where c.branch_id = ${b} and c.status = 'final' and rx.dispensed_qty < rx.qty) to_dispense,
        (select count(*)::int from invoices where branch_id = ${b} and status in ('unpaid','partial')) unpaid,
        (select coalesce(sum(p.amount),0) from payments p join invoices i on i.id = p.invoice_id where i.branch_id = ${b} and p.received_at between ${from} and ${to}) collected,
        (select count(*)::int from medicines where branch_id = ${b} and active and stock <= reorder_level) low_stock,
        (select count(*)::int from patients where branch_id = ${b} and created_at between ${from} and ${to}) new_patients`;
      return d;
    },
  },

  // ---------- staff, branches, catalogs (admin) ----------
  'staff.options': {
    roles: 'any',
    fn: async ({ sql, me }) =>
      sql`select id, name, role from staff where branch_id = ${me.branch_id} and active and role in ('doctor','therapist') order by name`,
  },

  'staff.list': {
    roles: [],
    fn: async ({ sql }) =>
      sql`select s.id, s.name, s.email, s.phone, s.role, s.active, s.branch_id, b.name branch_name
          from staff s join branches b on b.id = s.branch_id order by s.active desc, s.name`,
  },

  'staff.save': {
    roles: [],
    fn: async ({ sql, me }, a) => {
      const f = pick(a, ['name', 'phone', 'role', 'branch_id', 'active']);
      if (a.email !== undefined) { if (!EMAIL.test(a.email)) fail('Enter a valid email'); f.email = a.email.toLowerCase().trim(); }
      if (f.role !== undefined && !ROLES.includes(f.role)) fail('Unknown role');
      if (a.password) { if (String(a.password).length < 8) fail('Password must be at least 8 characters'); f.password_hash = hashPassword(a.password); }
      if (Number(a.id) === me.id && (f.active === false || (f.role && f.role !== 'admin'))) fail('You cannot remove your own admin access');
      let id = a.id;
      if (id) {
        await sql`update staff set ${sql(f)} where id = ${id}`;
      } else {
        need(f.name, 'Name is required'); need(f.email, 'Email is required'); need(f.role, 'Role is required');
        if (!f.password_hash) fail('Set a password (8+ characters)');
        f.branch_id = f.branch_id || me.branch_id;
        [{ id }] = await sql`insert into staff ${sql(f)} returning id`;
      }
      const { password_hash, ...logged } = f;
      await audit(sql, me, a.id ? 'update' : 'create', 'staff', id, { ...logged, password_changed: !!password_hash });
      return { id };
    },
  },

  'branches.list': { roles: [], fn: async ({ sql }) => sql`select * from branches order by id` },

  'branches.save': {
    roles: [],
    fn: async ({ sql, me }, a) => {
      const f = pick(a, ['name', 'code', 'address', 'phone', 'active']);
      let id = a.id;
      if (id) await sql`update branches set ${sql(f)} where id = ${id}`;
      else {
        need(f.name, 'Name is required'); need(f.code, 'Code is required');
        [{ id }] = await sql`insert into branches ${sql(f)} returning id`;
        for (const [name, category, mins] of SEED_THERAPIES)
          await sql`insert into therapies (branch_id, name, category, duration_min) values (${id}, ${name}, ${category}, ${mins})`;
      }
      await audit(sql, me, a.id ? 'update' : 'create', 'branch', id, f);
      return { id };
    },
  },

  'therapies.list': {
    roles: 'any',
    fn: async ({ sql, me }) => sql`select * from therapies where branch_id = ${me.branch_id} order by category, name`,
  },

  'therapies.save': {
    roles: [],
    fn: async ({ sql, me }, a) => {
      const f = pick(a, ['name', 'category', 'duration_min', 'price', 'active']);
      let id = a.id;
      if (id) await sql`update therapies set ${sql(f)} where id = ${id} and branch_id = ${me.branch_id}`;
      else { need(f.name, 'Name is required'); [{ id }] = await sql`insert into therapies ${sql({ ...f, branch_id: me.branch_id })} returning id`; }
      await audit(sql, me, a.id ? 'update' : 'create', 'therapy', id, f);
      return { id };
    },
  },

  'audit.list': {
    roles: [],
    fn: async ({ sql }, a) =>
      sql`select l.*, s.name staff_name from audit_log l left join staff s on s.id = l.staff_id
          where (${a.entity || null}::text is null or l.entity = ${a.entity || null})
          order by l.at desc limit 300`,
  },

  // ---------- patients ----------
  'patients.search': {
    roles: 'any',
    fn: async ({ sql, me }, a) => {
      const like = `%${String(a.q || '').trim()}%`;
      const status = a.status === 'all' ? null : (a.status || 'active');
      return sql`select id, patient_code, first_name, last_name, phone, gender, dob, city, status, created_at
        from patients where branch_id = ${me.branch_id}
          and (${status}::text is null or status = ${status})
          and (first_name || ' ' || coalesce(last_name,'') || ' ' || phone || ' ' || patient_code) ilike ${like}
        order by created_at desc limit 50`;
    },
  },

  'patients.create': {
    roles: ['receptionist', 'doctor'],
    fn: async ({ sql, me }, a) => {
      const f = pick(a, PATIENT_COLS);
      checkPatient(f, true);
      if (!a.force) {
        const [dup] = await sql`select patient_code from patients where branch_id = ${me.branch_id} and phone = ${f.phone} and lower(first_name) = lower(${f.first_name})`;
        if (dup) fail(`Possible duplicate: ${dup.patient_code} has the same name and phone. Save again to register anyway.`, 409);
      }
      const [p] = await sql`insert into patients ${sql({ ...f, branch_id: me.branch_id, created_by: me.id })} returning id, patient_code`;
      await audit(sql, me, 'create', 'patient', p.id, f);
      return p;
    },
  },

  'patients.update': {
    roles: ['receptionist', 'doctor'],
    fn: async ({ sql, me }, a) => {
      await patientInBranch(sql, me, a.id);
      const f = pick(a, PATIENT_COLS);
      checkPatient(f, false);
      if (f.status && !['active', 'inactive', 'archived'].includes(f.status)) fail('Unknown status');
      await sql`update patients set ${sql({ ...f, updated_at: new Date() })} where id = ${a.id}`;
      await audit(sql, me, 'update', 'patient', a.id, f);
    },
  },

  // One call for the patient page. Sections depend on role, so clinical
  // notes never reach front-desk, therapist or pharmacy screens.
  'patients.profile': {
    roles: 'any',
    fn: async ({ sql, me }, a) => {
      const [patient] = await sql`select * from patients where id = ${need(a.id, 'id')} and branch_id = ${me.branch_id}`;
      if (!patient) fail('Patient not found', 404);
      const out = { patient };
      out.appointments = await sql`select a.id, a.starts_at, a.status, a.reason, s.name doctor from appointments a
        left join staff s on s.id = a.doctor_id where a.patient_id = ${a.id} order by a.starts_at desc limit 50`;
      out.plans = await sql`select tp.id, tp.sessions_planned, tp.status, tp.instructions, tp.created_at, t.name therapy,
          (select count(*)::int from therapy_sessions ts where ts.plan_id = tp.id and ts.status = 'done') done
        from therapy_plans tp join therapies t on t.id = tp.therapy_id
        left join consultations c on c.id = tp.consultation_id
        where tp.patient_id = ${a.id} and (c.id is null or c.status = 'final') order by tp.created_at desc`;
      if (['admin', 'receptionist', 'pharmacist'].includes(me.role))
        out.invoices = await sql`select id, invoice_no, total, paid, status, created_at from invoices where patient_id = ${a.id} order by created_at desc`;
      if (['admin', ...CLINICAL].includes(me.role))
        out.consultations = await sql`select c.id, c.created_at, c.status, c.chief_complaint, c.diagnosis, s.name doctor
          from consultations c join staff s on s.id = c.doctor_id where c.patient_id = ${a.id} order by c.created_at desc`;
      return out;
    },
  },

  // ---------- appointments ----------
  'appointments.list': {
    roles: 'any',
    fn: async ({ sql, me }, a) =>
      sql`select a.*, p.patient_code, p.first_name, p.last_name, p.phone, s.name doctor,
             (select id from consultations c where c.appointment_id = a.id limit 1) consultation_id
          from appointments a join patients p on p.id = a.patient_id left join staff s on s.id = a.doctor_id
          where a.branch_id = ${me.branch_id} and a.starts_at between ${need(a.from, 'from')} and ${need(a.to, 'to')}
            and (${num(a.doctor_id)}::int is null or a.doctor_id = ${num(a.doctor_id)})
          order by a.starts_at`,
  },

  'appointments.create': {
    roles: ['receptionist', 'doctor'],
    fn: async ({ sql, me }, a) => {
      await patientInBranch(sql, me, a.patient_id);
      const doctor_id = await staffInBranch(sql, me, num(a.doctor_id), 'doctor');
      const f = { branch_id: me.branch_id, patient_id: a.patient_id, doctor_id, starts_at: need(a.starts_at, 'Date and time are required'),
        reason: a.reason || null, status: a.walk_in ? 'arrived' : 'booked', created_by: me.id };
      const [r] = await sql`insert into appointments ${sql(f)} returning id`;
      await audit(sql, me, 'create', 'appointment', r.id, f);
      return r;
    },
  },

  'appointments.setStatus': {
    roles: ['receptionist', 'doctor'],
    fn: async ({ sql, me }, a) => {
      if (!['booked', 'arrived', 'cancelled', 'no_show'].includes(a.status)) fail('Unknown status');
      const r = await sql`update appointments set status = ${a.status} where id = ${a.id} and branch_id = ${me.branch_id}
        and status not in ('done','in_consult') returning id`;
      if (!r.length) fail('This appointment can no longer be changed');
      await audit(sql, me, 'status:' + a.status, 'appointment', a.id);
    },
  },

  // ---------- OPD / consultations (doctor workspace) ----------
  'opd.queue': {
    roles: CLINICAL,
    fn: async ({ sql, me }, a) => {
      const mine = me.role === 'admin' ? null : me.id;
      const queue = await sql`select a.*, p.patient_code, p.first_name, p.last_name, p.gender, p.dob, s.name doctor,
             (select id from consultations c where c.appointment_id = a.id limit 1) consultation_id
          from appointments a join patients p on p.id = a.patient_id left join staff s on s.id = a.doctor_id
          where a.branch_id = ${me.branch_id} and a.starts_at between ${need(a.from, 'from')} and ${need(a.to, 'to')}
            and a.status in ('booked','arrived','in_consult','done')
            and (${mine}::int is null or a.doctor_id = ${mine} or a.doctor_id is null)
          order by (a.status = 'done'), (a.status <> 'arrived'), a.starts_at`;
      const drafts = await sql`select c.id, c.created_at, p.patient_code, p.first_name, p.last_name
          from consultations c join patients p on p.id = c.patient_id
          where c.branch_id = ${me.branch_id} and c.status = 'draft' and (${mine}::int is null or c.doctor_id = ${mine})
          order by c.created_at desc`;
      return { queue, drafts };
    },
  },

  'consult.start': {
    roles: CLINICAL,
    fn: async ({ sql, me }, a) => {
      await patientInBranch(sql, me, a.patient_id);
      if (a.appointment_id) {
        const [ex] = await sql`select id from consultations where appointment_id = ${a.appointment_id}`;
        if (ex) return { id: ex.id };
        const r = await sql`update appointments set status = 'in_consult', doctor_id = coalesce(doctor_id, ${me.id})
          where id = ${a.appointment_id} and branch_id = ${me.branch_id} and patient_id = ${a.patient_id} returning id`;
        if (!r.length) fail('Appointment not found', 404);
      }
      // Prakriti is constitutional: carry it forward from the last final visit.
      const [last] = await sql`select assessment from consultations where patient_id = ${a.patient_id} and status = 'final' order by created_at desc limit 1`;
      const assessment = Object.fromEntries(Object.entries(last ? last.assessment : {}).filter(([k]) => k.startsWith('prakriti.')));
      const [c] = await sql`insert into consultations ${sql({ branch_id: me.branch_id, patient_id: a.patient_id, doctor_id: me.id,
        appointment_id: a.appointment_id || null, assessment: sql.json(assessment) })} returning id`;
      await audit(sql, me, 'create', 'consultation', c.id);
      return { id: c.id };
    },
  },

  'consult.get': {
    roles: CLINICAL,
    fn: async ({ sql, me }, a) => {
      const [c] = await sql`select c.*, s.name doctor from consultations c join staff s on s.id = c.doctor_id
        where c.id = ${need(a.id, 'id')} and c.branch_id = ${me.branch_id}`;
      if (!c) fail('Consultation not found', 404);
      const [patient] = await sql`select * from patients where id = ${c.patient_id}`;
      const rx = await sql`select * from prescriptions where consultation_id = ${c.id} order by id`;
      const plans = await sql`select tp.*, t.name therapy from therapy_plans tp join therapies t on t.id = tp.therapy_id where tp.consultation_id = ${c.id} order by tp.id`;
      const history = await sql`select c.id, c.created_at, c.status, c.chief_complaint, c.diagnosis, s.name doctor
        from consultations c join staff s on s.id = c.doctor_id where c.patient_id = ${c.patient_id} and c.id <> ${c.id} order by c.created_at desc limit 20`;
      const activePlans = await sql`select tp.id, tp.sessions_planned, t.name therapy,
          (select count(*)::int from therapy_sessions ts where ts.plan_id = tp.id and ts.status = 'done') done
        from therapy_plans tp join therapies t on t.id = tp.therapy_id left join consultations cc on cc.id = tp.consultation_id
        where tp.patient_id = ${c.patient_id} and tp.status = 'active' and (cc.id is null or cc.status = 'final')`;
      return { consultation: c, patient, rx, plans, history, activePlans, editable: c.status === 'draft' && (c.doctor_id === me.id || me.role === 'admin') };
    },
  },

  'consult.save': {
    roles: CLINICAL,
    fn: async ({ sql, me }, a) => sql.begin(async tx => {
      const [c] = await tx`select * from consultations where id = ${need(a.id, 'id')} and branch_id = ${me.branch_id} for update`;
      if (!c) fail('Consultation not found', 404);
      if (c.doctor_id !== me.id && me.role !== 'admin') fail('Only the consulting doctor can edit this', 403);
      if (c.status === 'final') fail('This consultation is finalised and cannot be edited');
      const rx = (a.rx || []).filter(r => String(r.medicine_name || '').trim());
      const plans = (a.plans || []).filter(p => p.therapy_id);
      if (a.finalize) {
        need(a.diagnosis, 'Enter a diagnosis before finalising');
        if (rx.some(r => !(Number(r.qty) > 0))) fail('Each medicine needs a quantity to dispense before finalising');
      }
      const f = pick(a, ['chief_complaint', 'history', 'diagnosis', 'treatment_plan', 'advice', 'followup_date']);
      await tx`update consultations set ${tx({ ...f, assessment: tx.json(a.assessment || {}), status: a.finalize ? 'final' : 'draft', updated_at: new Date() })}
        where id = ${c.id}`;
      await tx`delete from prescriptions where consultation_id = ${c.id}`;
      for (const r of rx) {
        const [m] = r.medicine_id ? await tx`select id from medicines where id = ${r.medicine_id} and branch_id = ${me.branch_id}` : [];
        await tx`insert into prescriptions ${tx({ consultation_id: c.id, medicine_id: m ? m.id : null, medicine_name: r.medicine_name.trim(),
          dose: r.dose || null, frequency: r.frequency || null, anupana: r.anupana || null, duration_days: num(r.duration_days),
          qty: Number(r.qty) || 0, instructions: r.instructions || null })}`;
      }
      await tx`delete from therapy_plans where consultation_id = ${c.id}`;
      for (const p of plans) {
        const [t] = await tx`select id from therapies where id = ${p.therapy_id} and branch_id = ${me.branch_id}`;
        if (!t) fail('Unknown therapy');
        await tx`insert into therapy_plans ${tx({ branch_id: me.branch_id, patient_id: c.patient_id, consultation_id: c.id, therapy_id: t.id,
          sessions_planned: Math.max(1, Number(p.sessions_planned) || 1), instructions: p.instructions || null, created_by: me.id })}`;
      }
      if (a.finalize && c.appointment_id) await tx`update appointments set status = 'done' where id = ${c.appointment_id}`;
      await audit(tx, me, a.finalize ? 'finalize' : 'update', 'consultation', c.id, { diagnosis: f.diagnosis, rx: rx.length, plans: plans.length });
      return { status: a.finalize ? 'final' : 'draft' };
    }),
  },

  'consult.discard': {
    roles: CLINICAL,
    fn: async ({ sql, me }, a) => sql.begin(async tx => {
      const [c] = await tx`delete from consultations where id = ${a.id} and branch_id = ${me.branch_id} and status = 'draft'
        and (doctor_id = ${me.id} or ${me.role} = 'admin') returning appointment_id`;
      if (!c) fail('Only your own draft can be discarded');
      if (c.appointment_id) await tx`update appointments set status = 'arrived' where id = ${c.appointment_id}`;
      await audit(tx, me, 'discard', 'consultation', a.id);
    }),
  },

  // ---------- Panchakarma / therapy ----------
  'therapy.plans': {
    roles: ['doctor', 'therapist', 'receptionist'],
    fn: async ({ sql, me }, a) =>
      sql`select tp.*, t.name therapy, t.duration_min, p.patient_code, p.first_name, p.last_name,
             (select count(*)::int from therapy_sessions ts where ts.plan_id = tp.id and ts.status = 'done') done,
             (select count(*)::int from therapy_sessions ts where ts.plan_id = tp.id and ts.status = 'scheduled') scheduled
          from therapy_plans tp join therapies t on t.id = tp.therapy_id join patients p on p.id = tp.patient_id
          left join consultations c on c.id = tp.consultation_id
          where tp.branch_id = ${me.branch_id} and tp.status = 'active' and (c.id is null or c.status = 'final')
          order by tp.created_at desc`,
  },

  'therapy.schedule': {
    roles: ['doctor', 'therapist', 'receptionist'],
    fn: async ({ sql, me }, a) => {
      const [tp] = await sql`select id from therapy_plans where id = ${a.plan_id} and branch_id = ${me.branch_id} and status = 'active'`;
      if (!tp) fail('Therapy plan not found', 404);
      const therapist_id = await staffInBranch(sql, me, num(a.therapist_id), 'therapist');
      const [s] = await sql`insert into therapy_sessions ${sql({ plan_id: tp.id, scheduled_at: need(a.scheduled_at, 'Date and time are required'), therapist_id })} returning id`;
      await audit(sql, me, 'create', 'therapy_session', s.id, { plan_id: tp.id });
      return s;
    },
  },

  'therapy.sessions': {
    roles: ['doctor', 'therapist', 'receptionist'],
    fn: async ({ sql, me }, a) =>
      sql`select ts.*, t.name therapy, t.duration_min, tp.sessions_planned, tp.instructions, tp.patient_id,
             p.patient_code, p.first_name, p.last_name, st.name therapist
          from therapy_sessions ts join therapy_plans tp on tp.id = ts.plan_id join therapies t on t.id = tp.therapy_id
          join patients p on p.id = tp.patient_id left join staff st on st.id = ts.therapist_id
          where tp.branch_id = ${me.branch_id} and ts.scheduled_at between ${need(a.from, 'from')} and ${need(a.to, 'to')}
          order by ts.scheduled_at`,
  },

  'therapy.setSession': {
    roles: ['therapist', 'receptionist'],
    fn: async ({ sql, me }, a) => sql.begin(async tx => {
      if (!['scheduled', 'done', 'missed', 'cancelled'].includes(a.status)) fail('Unknown status');
      const [s] = await tx`select ts.*, tp.sessions_planned from therapy_sessions ts join therapy_plans tp on tp.id = ts.plan_id
        where ts.id = ${a.id} and tp.branch_id = ${me.branch_id} for update of ts`;
      if (!s) fail('Session not found', 404);
      await tx`update therapy_sessions set status = ${a.status}, notes = ${a.notes ?? s.notes},
        done_at = ${a.status === 'done' ? new Date() : null}, therapist_id = coalesce(therapist_id, ${me.role === 'therapist' ? me.id : null})
        where id = ${s.id}`;
      const [{ done }] = await tx`select count(*)::int done from therapy_sessions where plan_id = ${s.plan_id} and status = 'done'`;
      await tx`update therapy_plans set status = ${done >= s.sessions_planned ? 'completed' : 'active'} where id = ${s.plan_id} and status <> 'cancelled'`;
      await audit(tx, me, 'status:' + a.status, 'therapy_session', s.id);
    }),
  },

  'therapy.cancelPlan': {
    roles: ['doctor'],
    fn: async ({ sql, me }, a) => {
      await sql`update therapy_plans set status = 'cancelled' where id = ${a.id} and branch_id = ${me.branch_id}`;
      await audit(sql, me, 'cancel', 'therapy_plan', a.id);
    },
  },

  // ---------- pharmacy ----------
  'medicines.list': {
    roles: 'any',
    fn: async ({ sql, me }) => sql`select * from medicines where branch_id = ${me.branch_id} order by active desc, name`,
  },

  'medicines.save': {
    roles: ['pharmacist'],
    fn: async ({ sql, me }, a) => {
      const f = pick(a, ['name', 'form', 'unit', 'price', 'reorder_level', 'active']);
      let id = a.id;
      if (id) await sql`update medicines set ${sql(f)} where id = ${id} and branch_id = ${me.branch_id}`;
      else { need(f.name, 'Name is required'); [{ id }] = await sql`insert into medicines ${sql({ ...f, branch_id: me.branch_id })} returning id`; }
      await audit(sql, me, a.id ? 'update' : 'create', 'medicine', id, f);
      return { id };
    },
  },

  'medicines.adjust': {
    roles: ['pharmacist'],
    fn: async ({ sql, me }, a) => {
      const delta = Number(a.delta);
      if (!delta) fail('Enter a non-zero quantity');
      need(a.reason, 'Give a reason (e.g. new stock, expired, damaged)');
      const [m] = await sql`update medicines set stock = stock + ${delta} where id = ${a.id} and branch_id = ${me.branch_id} and stock + ${delta} >= 0 returning stock`;
      if (!m) fail('Stock cannot go below zero');
      await audit(sql, me, 'stock_adjust', 'medicine', a.id, { delta, reason: a.reason });
      return m;
    },
  },

  'pharmacy.pending': {
    roles: ['pharmacist'],
    fn: async ({ sql, me }) =>
      sql`select rx.*, c.created_at consult_at, c.patient_id, p.patient_code, p.first_name, p.last_name, s.name doctor, m.stock, m.unit, m.price
          from prescriptions rx join consultations c on c.id = rx.consultation_id join patients p on p.id = c.patient_id
          join staff s on s.id = c.doctor_id left join medicines m on m.id = rx.medicine_id
          where c.branch_id = ${me.branch_id} and c.status = 'final' and rx.dispensed_qty < rx.qty
          order by c.created_at, rx.id`,
  },

  'pharmacy.dispense': {
    roles: ['pharmacist'],
    fn: async ({ sql, me }, a) => sql.begin(async tx => {
      const [rx] = await tx`select rx.* from prescriptions rx join consultations c on c.id = rx.consultation_id
        where rx.id = ${a.id} and c.branch_id = ${me.branch_id} and c.status = 'final' for update of rx`;
      if (!rx) fail('Prescription not found', 404);
      const qty = Number(a.qty);
      if (!(qty > 0) || qty > Number(rx.qty) - Number(rx.dispensed_qty)) fail('Quantity is more than what is left to dispense');
      if (rx.medicine_id) {
        const [m] = await tx`update medicines set stock = stock - ${qty} where id = ${rx.medicine_id} and stock >= ${qty} returning stock`;
        if (!m) fail('Not enough stock');
      }
      await tx`update prescriptions set dispensed_qty = dispensed_qty + ${qty}, dispensed_at = now(), dispensed_by = ${me.id} where id = ${rx.id}`;
      await audit(tx, me, 'dispense', 'prescription', rx.id, { qty });
    }),
  },

  // ---------- billing ----------
  'invoices.list': {
    roles: ['receptionist', 'pharmacist'],
    fn: async ({ sql, me }, a) =>
      sql`select i.id, i.invoice_no, i.total, i.paid, i.status, i.created_at, p.patient_code, p.first_name, p.last_name
          from invoices i join patients p on p.id = i.patient_id
          where i.branch_id = ${me.branch_id} and (${a.status || null}::text is null or i.status = ${a.status || null})
          order by i.created_at desc limit 200`,
  },

  'invoices.get': {
    roles: ['receptionist', 'pharmacist'],
    fn: async ({ sql, me }, a) => {
      const [invoice] = await sql`select i.*, p.patient_code, p.first_name, p.last_name, p.phone, p.address_line, p.city,
          b.name branch_name, b.address branch_address, b.phone branch_phone
        from invoices i join patients p on p.id = i.patient_id join branches b on b.id = i.branch_id
        where i.id = ${a.id} and i.branch_id = ${me.branch_id}`;
      if (!invoice) fail('Invoice not found', 404);
      const payments = await sql`select py.*, s.name received_by_name from payments py left join staff s on s.id = py.received_by
        where invoice_id = ${invoice.id} order by received_at`;
      return { invoice, payments };
    },
  },

  'invoices.create': {
    roles: ['receptionist', 'pharmacist'],
    fn: async ({ sql, me }, a) => {
      await patientInBranch(sql, me, a.patient_id);
      const items = (a.items || []).map(i => ({ desc: String(i.desc || '').trim(), qty: Number(i.qty), rate: Number(i.rate) }));
      if (!items.length) fail('Add at least one item');
      for (const i of items) if (!i.desc || !(i.qty > 0) || !(i.rate >= 0)) fail('Each item needs a description, quantity and rate');
      const subtotal = items.reduce((s, i) => s + i.qty * i.rate, 0);
      const discount = Number(a.discount) || 0;
      if (discount < 0 || discount > subtotal) fail('Discount cannot be more than the subtotal');
      const total = Math.round((subtotal - discount) * 100) / 100;
      const [inv] = await sql`insert into invoices ${sql({ branch_id: me.branch_id, patient_id: a.patient_id, items: sql.json(items),
        discount, total, status: total === 0 ? 'paid' : 'unpaid', created_by: me.id })} returning id, invoice_no`;
      await audit(sql, me, 'create', 'invoice', inv.id, { total });
      return inv;
    },
  },

  'invoices.pay': {
    roles: ['receptionist', 'pharmacist'],
    fn: async ({ sql, me }, a) => sql.begin(async tx => {
      const [inv] = await tx`select * from invoices where id = ${a.id} and branch_id = ${me.branch_id} for update`;
      if (!inv) fail('Invoice not found', 404);
      if (!['unpaid', 'partial'].includes(inv.status)) fail('This invoice is already ' + inv.status);
      if (!['cash', 'upi', 'card', 'bank'].includes(a.mode)) fail('Choose a payment mode');
      const amount = Math.round(Number(a.amount) * 100) / 100;
      const due = Number(inv.total) - Number(inv.paid);
      if (!(amount > 0) || amount > due + 0.001) fail(`Amount must be between 0 and ${due.toFixed(2)}`);
      await tx`insert into payments ${tx({ invoice_id: inv.id, amount, mode: a.mode, reference: a.reference || null, received_by: me.id })}`;
      const paid = Number(inv.paid) + amount;
      await tx`update invoices set paid = ${paid}, status = ${paid >= Number(inv.total) - 0.001 ? 'paid' : 'partial'} where id = ${inv.id}`;
      await audit(tx, me, 'payment', 'invoice', inv.id, { amount, mode: a.mode });
    }),
  },

  'invoices.void': {
    roles: [],
    fn: async ({ sql, me }, a) => {
      const r = await sql`update invoices set status = 'void' where id = ${a.id} and branch_id = ${me.branch_id} and paid = 0 returning id`;
      if (!r.length) fail('Only an invoice with no payments can be voided');
      await audit(sql, me, 'void', 'invoice', a.id);
    },
  },
};
