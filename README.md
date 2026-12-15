# AAS Ayurveda ERP

Clinic management for AAS Ayurveda: patients, appointments, the doctor's OPD workspace with Ayurveda assessment, prescriptions, Panchakarma, pharmacy and billing.

One Vercel project serves both halves:

- `public/`: the web app (plain HTML/CSS/JS, works on desktop and mobile)
- `api/main.js`: the API (one serverless function)
- Postgres: the database (Neon, through Vercel)

## Deploy on Vercel (one time)

1. **Import the repo:** vercel.com → Add New → Project → import `rahuldec/AAS`. Keep the default settings and click Deploy. The first deploy will show "DATABASE_URL is not set"; that's expected.
2. **Add a database:** Project → Storage → Create Database → **Neon** (Postgres) → choose **Singapore** (`ap-southeast-1`), the closest Neon region to India (the app runs in Singapore too, set in `vercel.json`) → connect it to the project. Vercel adds `DATABASE_URL` for you.
3. **Add the session secret:** Project → Settings → Environment Variables → add `SESSION_SECRET` with a random string of 32+ characters. One way to make one: `openssl rand -hex 32`.
4. **Redeploy:** Deployments → ⋯ → Redeploy.
5. **Open the site:** the first visit shows **First-time setup**. Enter the clinic name and your admin email and password. The tables are created automatically.
6. **Add staff:** Admin → Staff (receptionists, doctors, therapists, pharmacists). Then Pharmacy → Medicine stock to add the medicine list. Then Admin → Therapy catalog to set prices (15 Panchakarma and allied therapies are pre-loaded).

After this, every `git push` to `main` deploys automatically.

## Who can do what

| Role | Access |
|---|---|
| Receptionist | Register and edit patients, appointments, schedule therapy sessions, billing |
| Doctor | OPD workspace: consultations, Ayurveda assessment, diagnosis, prescriptions, Panchakarma plans |
| Therapist | Therapy sessions: mark done or missed, add notes |
| Pharmacist | Dispense prescriptions, medicine stock, billing |
| Admin | Everything, plus staff, branches, therapy catalog and the audit log |

- Clinical notes (consultations) are only ever sent to doctors and admins. The server enforces this, not just the screen.
- Every user works inside their own branch, and all data is filtered by branch.
- Every create, update, login, payment and dispense is written to the audit log.

## The clinic flow

Reception registers the patient (AAS-ID) → books the appointment and marks "Arrived" → the doctor opens the OPD Workspace, starts the consultation, records Prakriti, Vikriti, Agni, Koshta, Dhatu, Mala, Nadi and vitals, then the diagnosis, prescription and Panchakarma plan → Finalise → the prescription appears in Pharmacy for dispensing (stock goes down) → the therapy plan appears in Panchakarma for scheduling → reception creates the invoice and records the payment.

Prakriti carries over automatically from the patient's last visit. A finalised consultation is locked.

## Run locally

```bash
npm install
node node_modules/@electric-sql/pglite-socket/dist/scripts/server.js --port=54329   # throwaway in-memory Postgres
```

Create `.env.local`:

```
DATABASE_URL=postgres://postgres:postgres@127.0.0.1:54329/postgres
SESSION_SECRET=<32+ random characters>
```

Then run `npm run dev` and open http://localhost:3000. Run `npm test` for the full clinic flow against an empty database.

## Not built yet

- SMS/WhatsApp reminders
- GST on invoices
- Medicine batch numbers and expiry dates
- Lab reports and file uploads
- Moving a patient between branches
- A cross-branch view for admins (an admin sees the branch set on their own staff record)
- A lockout after repeated failed logins
- Reports and exports
