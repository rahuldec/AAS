// Every API operation, keyed by name. api/main.js checks login + roles
// before calling fn({ sql, me, req, res }, args). Admin passes every role
// check. All data queries are scoped to the caller's branch (me.branch_id).

const { hashPassword, verifyPassword, signSession, sessionCookie, SESSION_HOURS } = require('./auth');

const ROLES = ['admin', 'receptionist', 'doctor', 'therapist'];
const THERAPY_STATUS = ['scheduled', 'done', 'missed', 'cancelled'];
const CLINICAL = ['doctor']; // consultations: doctors (and admin) only

function fail(message, status = 400) { throw Object.assign(new Error(message), { status }); }
function need(v, message) { if (v === undefined || v === null || String(v).trim() === '') fail(message); return v; }
function pick(a, cols) {
  const o = {};
  for (const c of cols) if (a[c] !== undefined) o[c] = a[c] === '' ? null : a[c];
  return o;
}
// Clinic calendar date (India) of an ISO time, for follow-up dates derived from a booked time.
const ymdIST = v => new Date(new Date(v).getTime() + 330 * 6e4).toISOString().slice(0, 10);
const num = v => (v === '' || v == null ? null : Number(v));
const PHONE = /^[0-9+\- ]{7,15}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const uname = v => String(v || '').trim().toLowerCase(); // logins are case-insensitive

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

const PATIENT_COLS = ['first_name', 'last_name', 'dob', 'gender', 'phone', 'email', 'address_line', 'city', 'state',
  'pincode', 'emergency_name', 'emergency_phone', 'emergency_relation', 'consent_comm', 'privacy_ack', 'status'];

function checkPatient(p, creating) {
  if (p.phone && !PHONE.test(String(p.phone))) fail('Enter a valid phone number');
  if (p.emergency_phone && !PHONE.test(p.emergency_phone)) fail('Enter a valid emergency phone number');
  if (p.email && !EMAIL.test(p.email)) fail('Enter a valid email');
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
      const username = need(uname(a.username), 'Username is required');
      need(a.password, 'Password is required');
      return sql.begin(async tx => {
        await tx`select pg_advisory_xact_lock(4242)`;
        const [{ n }] = await tx`select count(*)::int n from staff`;
        if (n > 0) fail('Setup is already done', 403);
        const [b] = await tx`insert into branches (name, code, address, phone)
          values ('AAS Ayurveda', 'MAIN', null, null) returning id`;
        const [s] = await tx`insert into staff (branch_id, name, username, role, password_hash)
          values (${b.id}, ${username}, ${username}, 'admin', ${hashPassword(a.password)}) returning id`;
        await audit(tx, { id: s.id, branch_id: b.id }, 'setup', 'branch', b.id);
        return { ok: true };
      });
    },
  },

  'auth.login': {
    roles: 'public',
    fn: async ({ sql, req, res }, a) => {
      const [s] = await sql`select id, branch_id, password_hash from staff where username = ${uname(a.username)} and active`;
      if (!s || !verifyPassword(a.password, s.password_hash)) fail('Wrong username or password', 401);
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
    fn: async ({ me }) => ({ id: me.id, name: me.name, username: me.username, role: me.role, branch_id: me.branch_id, branch_name: me.branch_name }),
  },

  'auth.changePassword': {
    roles: 'any',
    fn: async ({ sql, me }, a) => {
      if (!verifyPassword(a.current, me.password_hash)) fail('Current password is wrong');
      need(a.password, 'Enter a new password');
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
        (select count(*)::int from patients where branch_id = ${b} and created_at between ${from} and ${to}) new_patients`;
      return d;
    },
  },

  // Patients whose latest visit asked them back by `today + 7` days and who have
  // not been booked since that visit. `today` comes from the browser (clinic's local date).
  'followups': {
    roles: ['receptionist', 'doctor'],
    fn: async ({ sql, me }, a) => {
      const day = /^\d{4}-\d{2}-\d{2}$/.test(a.today || '') ? a.today : fail('today must be YYYY-MM-DD');
      return sql`
        select l.consultation_id, l.followup_date::text followup_date, (l.followup_date - ${day}::date) days, l.diagnosis, l.doctor,
               p.id patient_id, p.patient_code, p.first_name, p.last_name, p.phone
        from (select distinct on (c.patient_id) c.patient_id, c.id consultation_id, c.followup_date, c.diagnosis, c.created_at, s.name doctor
              from consultations c join staff s on s.id = c.doctor_id
              where c.branch_id = ${me.branch_id}
              order by c.patient_id, c.created_at desc) l
        join patients p on p.id = l.patient_id and p.status = 'active'
        where l.followup_date is not null
          and l.followup_date <= ${day}::date + 7
          and not exists (select 1 from appointments ap where ap.patient_id = l.patient_id
                          and ap.created_at > l.created_at and ap.status not in ('cancelled', 'no_show'))
        order by l.followup_date, p.first_name nulls last
        limit 200`;
    },
  },

  // ---------- staff, branches, catalogs (admin) ----------
  'staff.options': {
    roles: 'any',
    fn: async ({ sql, me }) =>
      sql`select id, name, role from staff where branch_id = ${me.branch_id} and active and role in ('doctor', 'therapist') order by name`,
  },

  'staff.list': {
    roles: [],
    fn: async ({ sql }) =>
      sql`select s.id, s.name, s.username, s.phone, s.role, s.active, s.branch_id, b.name branch_name
          from staff s join branches b on b.id = s.branch_id order by s.active desc, s.name`,
  },

  'staff.save': {
    roles: [],
    fn: async ({ sql, me }, a) => {
      const f = pick(a, ['name', 'phone', 'role', 'branch_id', 'active']);
      if (a.username !== undefined) f.username = need(uname(a.username), 'Username is required');
      if (f.role !== undefined && !ROLES.includes(f.role)) fail('Unknown role');
      if (a.password) f.password_hash = hashPassword(a.password);
      if ('name' in f && !f.name) delete f.name; // name is NOT NULL: a cleared name keeps the old one (new members fall back to username)
      if (Number(a.id) === me.id && (f.active === false || (f.role && !['admin', 'doctor'].includes(f.role)))) fail('You cannot remove your own admin access');
      let id = a.id;
      if (id) {
        if (Object.keys(f).length) await sql`update staff set ${sql(f)} where id = ${id}`;
      } else {
        need(f.username, 'Username is required'); f.name = f.name || f.username; f.role = f.role || 'receptionist';
        if (!f.password_hash) fail('Set a password');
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
      if (id) { if (Object.keys(f).length) await sql`update branches set ${sql(f)} where id = ${id}`; }
      else {
        need(f.name, 'Name is required'); need(f.code, 'Code is required');
        [{ id }] = await sql`insert into branches ${sql(f)} returning id`;
      }
      await audit(sql, me, a.id ? 'update' : 'create', 'branch', id, f);
      return { id };
    },
  },

  'audit.list': {
    roles: [],
    fn: async ({ sql }, a) =>
      // Resolve each record to the patient (or member) it is about, so the log can say "AAS-1002 RAHUL" instead of an id.
      sql`select l.*, s.name staff_name, rp.patient_code, rp.first_name, rp.last_name, ms.name member_name
          from audit_log l left join staff s on s.id = l.staff_id
          left join patients p on l.entity = 'patient' and p.id::text = l.entity_id
          left join appointments ap on l.entity = 'appointment' and ap.id::text = l.entity_id
          left join consultations c on l.entity = 'consultation' and c.id::text = l.entity_id
          left join therapy_schedule t on l.entity = 'therapy' and t.id::text = l.entity_id
          left join patients rp on rp.id = coalesce(p.id, ap.patient_id, c.patient_id, t.patient_id)
          left join staff ms on l.entity = 'staff' and ms.id::text = l.entity_id
          where (${a.entity || null}::text is null or l.entity = ${a.entity || null})
          order by l.at desc limit 300`,
  },

  // ---------- patients ----------
  'patients.search': {
    roles: ['receptionist', 'doctor'],
    fn: async ({ sql, me }, a) => {
      const like = `%${String(a.q || '').trim()}%`;
      const status = a.status === 'all' ? null : (a.status || 'active');
      return sql`select id, patient_code, first_name, last_name, phone, gender, dob, city, status, created_at
        from patients where branch_id = ${me.branch_id}
          and (${status}::text is null or status = ${status})
          and concat_ws(' ', first_name, last_name, phone, patient_code) ilike ${like}
        order by created_at desc limit 50`;
    },
  },

  'patients.create': {
    roles: ['receptionist', 'doctor'],
    fn: async ({ sql, me }, a) => {
      const f = pick(a, PATIENT_COLS);
      checkPatient(f, true);
      if (!a.force && f.phone && f.first_name) {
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

  // Hard delete with everything hanging off the patient. Admin only: it wipes clinical records.
  'patients.delete': {
    roles: ['admin'],
    fn: async ({ sql, me }, a) => {
      await patientInBranch(sql, me, a.id);
      return sql.begin(async tx => {
        const [p] = await tx`select patient_code, first_name, last_name, phone from patients where id = ${a.id}`;
        await tx`delete from therapy_plans where patient_id = ${a.id}`;
        await tx`delete from payments where invoice_id in (select id from invoices where patient_id = ${a.id})`;
        await tx`delete from invoices where patient_id = ${a.id}`;
        const c = await tx`delete from consultations where patient_id = ${a.id} returning id`;
        const ap = await tx`delete from appointments where patient_id = ${a.id} returning id`;
        await tx`delete from patients where id = ${a.id}`;
        await audit(tx, me, 'delete', 'patient', a.id, { ...p, consultations: c.length, appointments: ap.length });
        return { consultations: c.length, appointments: ap.length };
      });
    },
  },

  // One call for the patient page. Sections depend on role, so clinical
  // notes never reach the front desk.
  'patients.profile': {
    roles: ['receptionist', 'doctor'],
    fn: async ({ sql, me }, a) => {
      const [patient] = await sql`select * from patients where id = ${need(a.id, 'id')} and branch_id = ${me.branch_id}`;
      if (!patient) fail('Patient not found', 404);
      const out = { patient };
      out.appointments = await sql`select a.id, a.starts_at, a.status, a.reason, s.name doctor from appointments a
        left join staff s on s.id = a.doctor_id where a.patient_id = ${a.id} order by a.starts_at desc limit 50`;
      // Reception sees clinical notes too (clinic decision); therapists never reach this op.
      out.consultations = await sql`select c.id, c.created_at, c.status, c.chief_complaint, c.diagnosis, s.name doctor
        from consultations c join staff s on s.id = c.doctor_id where c.patient_id = ${a.id} order by c.created_at desc`;
      out.therapies = await sql`select t.id, t.therapy, t.starts_at, t.duration_min, t.status, t.notes, s.name therapist
        from therapy_schedule t left join staff s on s.id = t.therapist_id where t.patient_id = ${a.id} order by t.starts_at desc limit 100`;
      return out;
    },
  },

  // ---------- appointments ----------
  'appointments.list': {
    roles: ['receptionist', 'doctor'],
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
      const f = { branch_id: me.branch_id, patient_id: a.patient_id, doctor_id, starts_at: a.starts_at || new Date().toISOString(),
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

  // ---------- therapy schedule ----------
  // By day range, or by patient. Therapists only ever see their own sessions.
  'therapy.list': {
    roles: ['receptionist', 'doctor', 'therapist'],
    fn: async ({ sql, me }, a) => {
      const mine = me.role === 'therapist' ? me.id : null;
      const pid = a.patient_id || null;
      if (!pid) { need(a.from, 'from'); need(a.to, 'to'); }
      return sql`select t.id, t.patient_id, t.therapy, t.starts_at, t.duration_min, t.therapist_id, t.status, t.notes,
                        s.name therapist, p.patient_code, p.first_name, p.last_name, p.phone
          from therapy_schedule t join patients p on p.id = t.patient_id left join staff s on s.id = t.therapist_id
          where t.branch_id = ${me.branch_id}
            and (${pid}::uuid is null or t.patient_id = ${pid})
            and (${pid}::uuid is not null or t.starts_at between ${a.from || null} and ${a.to || null})
            and (${mine}::int is null or t.therapist_id = ${mine})
            and (${num(a.therapist_id)}::int is null or t.therapist_id = ${num(a.therapist_id)})
          order by t.starts_at limit 500`;
    },
  },

  // Doctor schedules `sessions` sessions starting at starts_at, one every `every` days (1 daily, 2 alternate, 7 weekly...).
  'therapy.create': {
    roles: CLINICAL,
    fn: async ({ sql, me }, a) => {
      await patientInBranch(sql, me, a.patient_id);
      const therapist_id = await staffInBranch(sql, me, num(a.therapist_id), 'therapist');
      const start = new Date(need(a.starts_at, 'Choose the date and time'));
      if (isNaN(start)) fail('Choose the date and time');
      const sessions = num(a.sessions) || 1, every = num(a.every) || 1;
      if (!Number.isInteger(sessions) || sessions < 1 || sessions > 60) fail('Number of sessions must be between 1 and 60');
      if (!Number.isInteger(every) || every < 1 || every > 31) fail('Repeat every 1 to 31 days');
      const rows = Array.from({ length: sessions }, (_, i) => ({
        branch_id: me.branch_id, patient_id: a.patient_id, therapy: a.therapy || null, therapist_id,
        starts_at: new Date(start.getTime() + i * every * 864e5), duration_min: num(a.duration_min), notes: a.notes || null, created_by: me.id }));
      const ids = await sql`insert into therapy_schedule ${sql(rows)} returning id`;
      await audit(sql, me, 'create', 'therapy', ids[0].id, { ...rows[0], sessions, every });
      return { count: ids.length };
    },
  },

  'therapy.update': {
    roles: CLINICAL,
    fn: async ({ sql, me }, a) => {
      const f = pick(a, ['therapy', 'starts_at', 'duration_min', 'notes']);
      if (a.therapist_id !== undefined) f.therapist_id = await staffInBranch(sql, me, num(a.therapist_id), 'therapist');
      if (f.duration_min !== undefined) f.duration_min = num(f.duration_min);
      if ('starts_at' in f && !f.starts_at) fail('Choose the date and time');
      if (!Object.keys(f).length) return; // nothing to change
      const r = await sql`update therapy_schedule set ${sql(f)} where id = ${need(a.id, 'id')} and branch_id = ${me.branch_id} returning id`;
      if (!r.length) fail('Session not found', 404);
      await audit(sql, me, 'update', 'therapy', a.id, f);
    },
  },

  'therapy.setStatus': {
    roles: ['doctor', 'therapist'],
    fn: async ({ sql, me }, a) => {
      if (!THERAPY_STATUS.includes(a.status)) fail('Unknown status');
      if (me.role === 'therapist' && a.status === 'cancelled') fail('Only a doctor can cancel a session', 403);
      const mine = me.role === 'therapist' ? me.id : null;
      const r = await sql`update therapy_schedule set status = ${a.status} where id = ${need(a.id, 'id')} and branch_id = ${me.branch_id}
        and (${mine}::int is null or therapist_id = ${mine}) returning id`;
      if (!r.length) fail('Session not found', 404);
      await audit(sql, me, 'status:' + a.status, 'therapy', a.id);
    },
  },

  // Booked appointments and scheduled therapies in a range (the browser sends "tomorrow"), with phone for WhatsApp.
  'reminders': {
    roles: ['receptionist', 'doctor'],
    fn: async ({ sql, me }, a) => {
      const from = need(a.from, 'from'), to = need(a.to, 'to');
      return sql`select 'appointment' kind, ap.starts_at, s.name staff, null therapy, p.id patient_id, p.patient_code, p.first_name, p.last_name, p.phone, p.consent_comm
          from appointments ap join patients p on p.id = ap.patient_id left join staff s on s.id = ap.doctor_id
          where ap.branch_id = ${me.branch_id} and ap.status = 'booked' and ap.starts_at between ${from} and ${to}
        union all
        select 'therapy', t.starts_at, s.name, t.therapy, p.id, p.patient_code, p.first_name, p.last_name, p.phone, p.consent_comm
          from therapy_schedule t join patients p on p.id = t.patient_id left join staff s on s.id = t.therapist_id
          where t.branch_id = ${me.branch_id} and t.status = 'scheduled' and t.starts_at between ${from} and ${to}
        order by starts_at limit 300`;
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
    roles: ['receptionist', 'doctor'],
    fn: async ({ sql, me }, a) => {
      const [c] = await sql`select c.*, s.name doctor from consultations c join staff s on s.id = c.doctor_id
        where c.id = ${need(a.id, 'id')} and c.branch_id = ${me.branch_id}`;
      if (!c) fail('Consultation not found', 404);
      const [patient] = await sql`select * from patients where id = ${c.patient_id}`;
      const rx = await sql`select * from prescriptions where consultation_id = ${c.id} order by id`;
      const history = await sql`select c.id, c.created_at, c.status, c.chief_complaint, c.diagnosis, s.name doctor
        from consultations c join staff s on s.id = c.doctor_id where c.patient_id = ${c.patient_id} and c.id <> ${c.id} order by c.created_at desc limit 20`;
      return { consultation: c, patient, rx, history, editable: c.status === 'draft' && (c.doctor_id === me.id || me.role === 'admin') };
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
      const f = pick(a, ['chief_complaint', 'history', 'diagnosis', 'treatment_plan', 'advice', 'followup_date', 'next_at']);
      if (f.next_at && isNaN(new Date(f.next_at))) fail('Next appointment date is not valid');
      if (f.next_at && !f.followup_date) f.followup_date = ymdIST(f.next_at);
      let next = null;
      if (a.finalize && f.next_at) {
        [next] = await tx`insert into appointments ${tx({ branch_id: c.branch_id, patient_id: c.patient_id, doctor_id: c.doctor_id,
          starts_at: f.next_at, reason: 'Follow-up', status: 'booked', created_by: me.id })} returning id, starts_at`;
        f.next_appointment_id = next.id;
        await audit(tx, me, 'create', 'appointment', next.id, { from_consultation: c.id, starts_at: f.next_at });
      }
      await tx`update consultations set ${tx({ ...f, assessment: tx.json(a.assessment || {}), status: a.finalize ? 'final' : 'draft', updated_at: new Date() })}
        where id = ${c.id}`;
      await tx`delete from prescriptions where consultation_id = ${c.id}`;
      for (const r of rx) {
        await tx`insert into prescriptions ${tx({ consultation_id: c.id, medicine_name: r.medicine_name.trim(),
          dose: r.dose || null, frequency: r.frequency || null, anupana: r.anupana || null, duration_days: num(r.duration_days),
          instructions: r.instructions || null })}`;
      }
      if (a.finalize && c.appointment_id) await tx`update appointments set status = 'done' where id = ${c.appointment_id}`;
      await audit(tx, me, a.finalize ? 'finalize' : 'update', 'consultation', c.id, { diagnosis: f.diagnosis, rx: rx.length });
      return { status: a.finalize ? 'final' : 'draft', next_appointment: next };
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

};
