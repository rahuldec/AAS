// Whole schema, idempotent: run once per cold start by lib/db.js ready().
// Kept as a JS string (not a .sql file) so Vercel always bundles it.
module.exports = `
create table if not exists branches (
  id serial primary key,
  name text not null,
  code text unique not null,
  address text,
  phone text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists staff (
  id serial primary key,
  branch_id int not null references branches(id),
  name text not null,
  username text unique not null,
  phone text,
  role text not null check (role in ('admin','receptionist','doctor','therapist','pharmacist')),
  password_hash text not null,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- Logins moved from email to username; rename on databases created before that.
do $$ begin
  if exists (select 1 from information_schema.columns where table_name = 'staff' and column_name = 'email') then
    alter table staff rename column email to username;
  end if;
end $$;

create sequence if not exists patient_seq start 1001;

-- Demographics only. Clinical data lives in consultations/prescriptions.
create table if not exists patients (
  id uuid primary key default gen_random_uuid(),
  patient_code text unique not null default ('AAS-' || nextval('patient_seq')),
  branch_id int not null references branches(id),
  first_name text not null,
  last_name text,
  dob date,
  gender text check (gender in ('male','female','other')),
  phone text not null,
  email text,
  address_line text,
  city text,
  state text,
  pincode text,
  emergency_name text,
  emergency_phone text,
  emergency_relation text,
  consent_comm boolean not null default false,
  privacy_ack boolean not null default false,
  status text not null default 'active' check (status in ('active','inactive','archived')),
  created_by int references staff(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists patients_branch_phone on patients(branch_id, phone);

create table if not exists appointments (
  id serial primary key,
  branch_id int not null references branches(id),
  patient_id uuid not null references patients(id),
  doctor_id int references staff(id),
  starts_at timestamptz not null,
  reason text,
  status text not null default 'booked' check (status in ('booked','arrived','in_consult','done','cancelled','no_show')),
  created_by int references staff(id),
  created_at timestamptz not null default now()
);
create index if not exists appointments_branch_time on appointments(branch_id, starts_at);

create table if not exists consultations (
  id serial primary key,
  branch_id int not null references branches(id),
  patient_id uuid not null references patients(id),
  doctor_id int not null references staff(id),
  appointment_id int references appointments(id),
  status text not null default 'draft' check (status in ('draft','final')),
  chief_complaint text,
  history text,
  assessment jsonb not null default '{}',
  diagnosis text,
  treatment_plan text,
  advice text,
  followup_date date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists consultations_patient on consultations(patient_id, created_at desc);

create table if not exists medicines (
  id serial primary key,
  branch_id int not null references branches(id),
  name text not null,
  form text,
  unit text,
  price numeric(10,2) not null default 0,
  stock numeric(10,2) not null default 0,
  reorder_level numeric(10,2) not null default 0,
  active boolean not null default true
);

create table if not exists prescriptions (
  id serial primary key,
  consultation_id int not null references consultations(id) on delete cascade,
  medicine_id int references medicines(id),
  medicine_name text not null,
  dose text,
  frequency text,
  anupana text,
  duration_days int,
  qty numeric(10,2) not null default 0,
  instructions text,
  dispensed_qty numeric(10,2) not null default 0,
  dispensed_at timestamptz,
  dispensed_by int references staff(id)
);

create table if not exists therapies (
  id serial primary key,
  branch_id int not null references branches(id),
  name text not null,
  category text not null default 'panchakarma',
  duration_min int,
  price numeric(10,2) not null default 0,
  active boolean not null default true
);

create table if not exists therapy_plans (
  id serial primary key,
  branch_id int not null references branches(id),
  patient_id uuid not null references patients(id),
  consultation_id int references consultations(id) on delete cascade,
  therapy_id int not null references therapies(id),
  sessions_planned int not null default 1 check (sessions_planned > 0),
  instructions text,
  status text not null default 'active' check (status in ('active','completed','cancelled')),
  created_by int references staff(id),
  created_at timestamptz not null default now()
);

create table if not exists therapy_sessions (
  id serial primary key,
  plan_id int not null references therapy_plans(id) on delete cascade,
  scheduled_at timestamptz not null,
  therapist_id int references staff(id),
  status text not null default 'scheduled' check (status in ('scheduled','done','missed','cancelled')),
  notes text,
  done_at timestamptz
);

create sequence if not exists invoice_seq start 1;

create table if not exists invoices (
  id serial primary key,
  invoice_no text unique not null default ('INV-' || lpad(nextval('invoice_seq')::text, 5, '0')),
  branch_id int not null references branches(id),
  patient_id uuid not null references patients(id),
  items jsonb not null default '[]',
  discount numeric(10,2) not null default 0,
  total numeric(10,2) not null,
  paid numeric(10,2) not null default 0,
  status text not null default 'unpaid' check (status in ('unpaid','partial','paid','void')),
  created_by int references staff(id),
  created_at timestamptz not null default now()
);

create table if not exists payments (
  id serial primary key,
  invoice_id int not null references invoices(id),
  amount numeric(10,2) not null check (amount > 0),
  mode text not null check (mode in ('cash','upi','card','bank')),
  reference text,
  received_by int references staff(id),
  received_at timestamptz not null default now()
);

create table if not exists audit_log (
  id bigserial primary key,
  staff_id int,
  branch_id int,
  action text not null,
  entity text not null,
  entity_id text,
  data jsonb,
  at timestamptz not null default now()
);
create index if not exists audit_at on audit_log(at desc);

-- Every patient field is optional (clinic asked for no mandatory fields).
alter table patients alter column first_name drop not null;
alter table patients alter column phone drop not null;

-- Therapy sessions the doctor schedules and assigns to a therapist. Therapy is free text (no catalogue to maintain).
create table if not exists therapy_schedule (
  id serial primary key,
  branch_id int not null references branches(id),
  patient_id uuid not null references patients(id) on delete cascade,
  therapy text,
  starts_at timestamptz not null,
  duration_min int,
  therapist_id int references staff(id),
  status text not null default 'scheduled' check (status in ('scheduled','done','missed','cancelled')),
  notes text,
  created_by int references staff(id),
  created_at timestamptz not null default now()
);
create index if not exists therapy_schedule_day on therapy_schedule(branch_id, starts_at);

-- Next appointment the doctor sets during the consultation; booked when the consultation is finalised.
alter table consultations add column if not exists next_at timestamptz;
alter table consultations add column if not exists next_appointment_id int references appointments(id) on delete set null;

-- Single clinic: branches are hidden in the app. If more than one branch was ever created, fold every
-- record into the first one so nobody's data becomes invisible. No-op when there is one branch; deletes nothing.
do $$ declare main int; begin
  select min(id) into main from branches;
  if main is not null and exists (select 1 from branches where id <> main and active) then
    update staff set branch_id = main where branch_id <> main;
    update patients set branch_id = main where branch_id <> main;
    update appointments set branch_id = main where branch_id <> main;
    update consultations set branch_id = main where branch_id <> main;
    update therapy_schedule set branch_id = main where branch_id <> main;
    update medicines set branch_id = main where branch_id <> main;
    update therapies set branch_id = main where branch_id <> main;
    update therapy_plans set branch_id = main where branch_id <> main;
    update invoices set branch_id = main where branch_id <> main;
    update branches set active = false where id <> main;
  end if;
end $$;
`;
