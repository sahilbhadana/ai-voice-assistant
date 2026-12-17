# AI Voice Assistant Appointment Booking API

A FastAPI backend and browser UI for conversational medical appointment booking. Patients and staff book by typing or speaking in English or Hindi; a local Llama 3 model turns each message into booking fields, and plain Python plus PostgreSQL make every booking decision. The system also covers date-aware scheduling, patient profiles, notification consent, SMS/email notifications, staff operations, external system sync, audit logging, and demand analytics.

Every endpoint requires sign-in, and only accounts created by an administrator can sign in.

## Features

- Web UI with sign-in screen, chat, booking, daily schedule, analytics, user management and audit log
- Voice input and read-aloud replies in the chat (browser speech recognition and synthesis)
- Conversational booking flow with session memory and tap-to-answer suggestions
- English/Hindi response support in the chat flow
- LLM-based intent extraction with Ollama/Llama 3
- Sign-in required on every endpoint; admin-managed accounts, instant revoke and login lockout
- Date-aware doctor availability and appointment booking
- Patient profile and appointment history tracking
- Signed bearer-token authentication
- Role-based access control for staff operations
- Session locking for staff review
- Consent capture for booking notifications
- Email confirmations and Twilio SMS reminders
- Signed appointment action tokens for cancel/reschedule flows
- EHR/calendar webhook sync with retry metadata
- Demand analytics and reporting
- Audit logs for sensitive staff actions
- Alembic migration scaffolding
- Optional background SMS reminder scheduler
- Automated access-control tests and a demo data loader

## Tech Stack

- FastAPI
- Python
- PostgreSQL
- SQLAlchemy
- Alembic
- Pydantic
- Twilio
- Ollama/Llama 3
- Plain HTML, CSS and JavaScript frontend (no build step), Web Speech API for voice
- Python `unittest` with FastAPI's `TestClient` for tests

## Setup

### 1. Clone And Install

```bash
git clone <your-repo-url>
cd ai-voice-assistant
python -m venv venv
venv\Scripts\activate
pip install -r requirements.txt
```

### 2. Configure Environment

Copy the example file:

```bash
cp .env.example .env
```

The app reads settings from environment variables and does not load `.env` by itself. Either set them in the shell that runs the server (for example `$env:APP_SECRET_KEY = "..."` in PowerShell), or let Uvicorn load the file: `pip install python-dotenv`, then start with `uvicorn app.main:app --reload --env-file .env`.

Important environment variables:

```bash
DATABASE_URL=postgresql://postgres:password@localhost/hospital_ai
APP_SECRET_KEY=replace-with-a-long-random-secret
AUTH_TOKEN_TTL_SECONDS=86400
PUBLIC_API_BASE_URL=http://127.0.0.1:8000

ALLOW_PUBLIC_REGISTRATION=false
MAX_FAILED_LOGINS=5
FAILED_LOGIN_WINDOW_SECONDS=900
LOGIN_LOCKOUT_SECONDS=900

SMTP_SERVER=smtp.gmail.com
SMTP_PORT=587
SENDER_EMAIL=your-email@gmail.com
SENDER_PASSWORD=your-app-password
SENDER_NAME=City Hospital

TWILIO_ACCOUNT_SID=your_account_sid
TWILIO_AUTH_TOKEN=your_auth_token
TWILIO_PHONE_NUMBER=+1234567890
TWILIO_WHATSAPP_FROM=whatsapp:+14155238886

EHR_WEBHOOK_URL=
CALENDAR_WEBHOOK_URL=

ENABLE_REMINDER_SCHEDULER=false
REMINDER_SCHEDULER_INTERVAL_SECONDS=300
REMINDER_WINDOW_MINUTES=1440
```

### 3. Database

For a new local database, the app still runs `Base.metadata.create_all()` on startup.

For existing databases or production-style schema changes, use Alembic:

```bash
alembic upgrade head
```

For quick local experiments you can also point `DATABASE_URL` at SQLite, for example `sqlite:///./local.db`.

### 4. Load Demo Data (optional)

For a walkthrough, load five doctors with daily slots, one account per role, and about 85 sample appointments spread over the past and next 7 days:

```bash
python -m scripts.seed_demo --password "choose-a-demo-password"
```

This creates `admin@clinic.example`, `receptionist@clinic.example`, `doctor@clinic.example`, `patient@clinic.example` and `analyst@clinic.example`, all with the password you pass. The script skips anything that already exists, so it is safe to run twice.

### 5. Start Ollama

```bash
ollama run llama3
```

### 6. Start API

```bash
uvicorn app.main:app --reload
```

API docs:

```text
http://127.0.0.1:8000/docs
```

Use the **Authorize** button in the docs with a token from `POST /auth/login` to call protected endpoints.

### 7. Run Tests

```bash
python -m unittest discover -s tests -v
```

The tests use a temporary SQLite database and a stubbed LLM, so they need neither PostgreSQL nor Ollama.

## Web UI

The repo includes a browser UI in `frontend/` (plain HTML, CSS and JavaScript, no build step). FastAPI serves it at:

```text
http://127.0.0.1:8000/ui/
```

Nothing is visible until you sign in. On a brand-new database the sign-in page asks you to create the first admin instead.

| Section | Who sees it | What it does |
| --- | --- | --- |
| Chat | Admin, receptionist, patient | Multi-turn booking over `/chat`. Tap-to-answer chips, voice input through the browser's speech recognition, and optional read-aloud replies. Patients skip the name and email steps because bookings go to their own account |
| Book | Admin, receptionist, patient, doctor (view only) | Pick a specialization and date, see open and taken times, and book through `/book` |
| Appointments | Admin, receptionist, doctor | Daily schedule across all doctors with day navigation, status filters, reschedule and cancel; click a patient to open their history |
| My appointments | Patient | The patient's own appointment history |
| Analytics | Admin, analyst | Status totals, appointments by day (click a day to open its schedule), demand and capacity used by specialization, appointments by doctor |
| Users | Admin | Create accounts, change roles, and disable or re-enable sign-in |
| Audit log | Admin | Sign-ins, failed sign-ins and every sensitive staff action, with search |

Voice input works in Chrome and Edge on `localhost` or HTTPS, after the browser asks for microphone permission. Speech is recognised by the browser's own speech service, not by this server. Spoken answers such as "one" or "Hindi" at the language step are mapped to the right option.

Other interactive details: session expiry returns you to the sign-in page with a message, wrong passwords shake the form, cancellations ask for confirmation, and changed rows briefly highlight.

### Demo Walkthrough

With demo data loaded (see Setup step 4), this order shows every feature in about five minutes:

1. Enter a wrong password to show the error, then sign in as `admin@clinic.example`.
2. Show today's schedule, step to tomorrow, filter by status, and cancel an appointment.
3. Click a patient's email to open their full history.
4. Open Users, add a user, then disable `doctor@clinic.example`.
5. Sign out and try to sign in as the doctor: access is refused.
6. Sign in as `patient@clinic.example` and book by voice: tap the mic, say "Hindi" or "English", then the specialization and time.
7. Sign back in as admin and open the audit log to show every step recorded.
8. Open Analytics and click a day on the chart to jump to its schedule.

## Authentication

Every API endpoint requires a signed bearer token, except these:

| Endpoint | Why it is public |
| --- | --- |
| `GET /` | Health check |
| `GET /auth/setup` | Tells the sign-in page whether the first admin still needs to be created |
| `POST /auth/register` | Creates the first admin on an empty database; closed after that |
| `POST /auth/login` | Sign in |
| `GET /appointments/cancel/{token}`, `POST /appointments/action` | Authorised by a signed appointment token that expires after 7 days |

A test in `tests/test_auth.py` walks every registered route and fails if any other endpoint answers without a token.

Who can sign in:

- Only accounts an admin has created. Public registration is closed once the first admin exists (set `ALLOW_PUBLIC_REGISTRATION=true` to let people self-register as patients).
- Admins disable an account from the Users page or `PATCH /auth/users/{id}`. A disabled user cannot sign in, and any token they already hold stops working on the next request.
- Five failed sign-ins for one email within 15 minutes lock that email out for 15 minutes (`429 Too Many Requests`). Limits are configurable with `MAX_FAILED_LOGINS`, `FAILED_LOGIN_WINDOW_SECONDS` and `LOGIN_LOCKOUT_SECONDS`.
- An admin cannot disable or demote their own account, and the last active admin cannot be removed.
- Sign-ins and failed sign-ins are written to the audit log.

Passwords are stored as salted PBKDF2-SHA256 hashes. Tokens are HMAC-SHA256 signed with `APP_SECRET_KEY`. If that variable is missing, the app generates a random key at startup instead of using a known default, so tokens cannot be forged; sign-ins then end when the server restarts.

Chat sessions are bound to the user who started them, so one user cannot continue another user's conversation.

Roles: `admin`, `receptionist`, `doctor`, `patient`, `analyst`.

### First Admin

```json
POST /auth/register
{
  "name": "Sahil",
  "email": "sahil@example.com",
  "password": "strong-password"
}
```

Only works while the database has no users. The account is always created as `admin`.

### Manage Users (admin)

```http
GET /auth/users
POST /auth/users            {"name", "email", "password", "role"}
PATCH /auth/users/{id}      {"role": "doctor"} or {"is_active": false}
```

### Login

```json
POST /auth/login
{
  "email": "sahil@example.com",
  "password": "strong-password"
}
```

Use the returned token:

```http
Authorization: Bearer <access_token>
```

### Current User

```http
GET /auth/me
Authorization: Bearer <access_token>
```

## Booking

### Book Appointment

Requires role: `admin`, `receptionist`, or `patient`.

```json
POST /book
Authorization: Bearer <access_token>
{
  "patient_name": "John Doe",
  "patient_email": "john@example.com",
  "patient_phone": "+15551234567",
  "doctor_specialization": "cardiologist",
  "date": "2026-04-22",
  "time": "10:00",
  "consent_granted": true,
  "consent_notes": "Patient agreed to SMS reminders"
}
```

Response includes signed action tokens:

```json
{
  "message": "Appointment booked",
  "appointment_id": "APT-123",
  "appointment": {
    "id": 123,
    "doctor_name": "Dr. Sharma",
    "appointment_date": "2026-04-22",
    "appointment_time": "10:00",
    "status": "booked"
  },
  "actions": {
    "cancel_token": "...",
    "reschedule_token": "..."
  }
}
```

### Doctors

Any signed-in user.

```http
GET /doctors
Authorization: Bearer <access_token>
```

Returns every doctor with name and specialization; the UI uses it for its drop-downs.

### Availability

Any signed-in user.

```http
GET /availability?specialization=cardiologist&date=2026-04-22
Authorization: Bearer <access_token>
```

### Slots

Any signed-in user.

```http
GET /slots?specialization=cardiologist&date=2026-04-22
Authorization: Bearer <access_token>
```

### Daily Schedule

Requires role: `admin`, `receptionist`, or `doctor`.

```http
GET /appointments?date=2026-04-22&specialization=cardiologist
Authorization: Bearer <access_token>
```

Returns every appointment on that day (today if `date` is omitted) with patient, doctor, specialization, time and status, sorted by time. `specialization` is optional.

### History

Requires role: `admin`, `receptionist`, `doctor`, or `patient`.

```json
POST /history
Authorization: Bearer <access_token>
{
  "patient_email": "john@example.com"
}
```

### Cancel

Requires role: `admin`, `receptionist`, or `doctor`.

```json
POST /cancel
Authorization: Bearer <access_token>
{
  "appointment_id": 123
}
```

### Reschedule

Requires role: `admin`, `receptionist`, or `doctor`.

```json
POST /reschedule
Authorization: Bearer <access_token>
{
  "appointment_id": 123,
  "new_date": "2026-04-23",
  "new_time": "14:00"
}
```

### Signed Appointment Actions

Patients can use signed tokens from the booking response.

Cancel with a token:

```http
GET /appointments/cancel/{token}
```

Reschedule with a token:

```json
POST /appointments/action
{
  "token": "<reschedule_token>",
  "new_date": "2026-04-23",
  "new_time": "14:00"
}
```

## Conversational Chat

Requires role: `admin`, `receptionist`, or `patient`.

The `/chat` route keeps an in-memory session and walks through language selection, name, email, phone, specialization, and time selection. For patients, name and email come from their account, so those steps are skipped. A session belongs to the user who started it. Profile answers (name, email, phone) are handled without calling the LLM, and if Ollama is down the chat says so instead of failing.

```json
POST /chat
Authorization: Bearer <access_token>
{
  "session_id": "user-001",
  "text": "Book appointment"
}
```

Responses can include:

| Field | When |
| --- | --- |
| `response` | Always: the assistant's reply text |
| `options` | When asking for a time preference (earliest, any time, morning, afternoon) |
| `suggested_slots` | When offering times, either after a preference is chosen or when the requested time is taken. Reply with a time or "yes" for the first one |
| `booking_result` | After a successful booking |
| `error: "llm_unavailable"` | When Ollama cannot be reached |

The success message only says a confirmation email was sent when sending actually worked.

Session locks can pause a conversation while staff reviews it.

## Consent Capture

Notification consent is recorded during booking and can also be managed directly.

Requires role: `admin`, `receptionist`, or `doctor`.

```json
POST /consents
Authorization: Bearer <access_token>
{
  "patient_email": "john@example.com",
  "consent_type": "booking_notifications",
  "granted": true,
  "captured_by": "front-desk",
  "source": "phone",
  "notes": "Patient agreed verbally"
}
```

View consent history:

```http
GET /consents/john@example.com
Authorization: Bearer <access_token>
```

SMS reminders check the latest `booking_notifications` consent before sending.

## Session Locking

Requires role: `admin`, `receptionist`, or `doctor`.

```json
POST /sessions/lock
Authorization: Bearer <access_token>
{
  "session_id": "user-001",
  "locked_by": "front-desk",
  "reason": "Manual review"
}
```

```http
GET /sessions/user-001/lock
POST /sessions/user-001/unlock
```

When a session is locked, the chat route returns a lock message instead of mutating session state.

## Notifications

### Manual SMS Reminder Dispatch

Requires role: `admin` or `receptionist`.

```http
POST /notifications/reminders?minutes_ahead=1440
Authorization: Bearer <access_token>
```

### Optional Scheduler

Enable automatic reminder scans:

```bash
ENABLE_REMINDER_SCHEDULER=true
REMINDER_SCHEDULER_INTERVAL_SECONDS=300
REMINDER_WINDOW_MINUTES=1440
```

The scheduler runs in a background daemon thread on app startup.

## EHR And Calendar Integration

The integration service can sync appointments to configured webhooks.

Set:

```bash
EHR_WEBHOOK_URL=https://ehr.example.com/webhook
CALENDAR_WEBHOOK_URL=https://calendar.example.com/webhook
```

Sync appointment:

```json
POST /integrations/sync
Authorization: Bearer <access_token>
{
  "appointment_id": 123,
  "target_system": "all"
}
```

Valid targets:

- `all`
- `ehr`
- `calendar`

View sync history:

```http
GET /integrations/123/history
Authorization: Bearer <access_token>
```

Retry queued or failed syncs:

```http
POST /integrations/retry?limit=20
Authorization: Bearer <access_token>
```

## Analytics

Requires role: `admin` or `analyst`.

```json
POST /analytics/demand
Authorization: Bearer <access_token>
{
  "start_date": "2026-04-01",
  "end_date": "2026-04-30"
}
```

The report includes:

- total appointments
- appointments by status
- appointments by day
- appointments by doctor
- demand by specialization
- capacity used per specialization (`utilization_percent`)

Slots repeat every day, so capacity for a period is daily slots × days in the period. `utilization_percent` is the share of that capacity taken by booked, rescheduled, completed or no-show appointments; cancelled appointments free their slot. Each specialization row also returns `occupied_slots` and `capacity`, and `period.days` gives the number of days used.

## Audit Logs

Requires role: `admin`.

```http
GET /audit/logs?limit=100
Authorization: Bearer <access_token>
```

Audited actions include sign-ins, failed sign-ins (with whether the account was locked), first-admin setup, user creation and changes, booking, AI booking, schedule and history access, cancel/reschedule, consent access, session locks, integration syncs, analytics access, and audit log reads.

## AI Booking Endpoints

Extract intent (any signed-in user):

```json
POST /ai/extract
{"text": "Cardiologist tomorrow at 10", "language": "en"}
```

Book from natural language (`admin`, `receptionist` or `patient`):

```json
POST /ai/book
{"text": "Book a cardiologist at 10"}
```

Patients always book for their own account. Staff must also send `patient_name` and `patient_email`. Both endpoints return `503` if the LLM is unavailable.

## Operational Notes

- Use `APP_SECRET_KEY` with a long random value before real usage.
- Use Alembic for existing databases because `create_all()` does not add new columns to existing tables.
- Configure Twilio credentials before enabling SMS sends.
- Configure SMTP credentials before relying on email confirmations.
- Keep `ENABLE_REMINDER_SCHEDULER=false` during local testing unless you intentionally want background reminder scans.
- The in-memory session store is simple and resets when the app restarts. Redis would be the next step for production sessions.
- Login lockout counters and chat-session owners are also kept in memory, per server process. Run one process, or move them to Redis, before scaling out.
- The UI keeps the sign-in token in the browser's local storage. Serve it over HTTPS outside local development.

## Project Structure

```text
app/
  main.py                     App setup, routers, serves frontend/ at /ui/
  api/routes.py               Auth, users, booking, schedule, consent, integrations, analytics, audit
  api/chat_routes.py          /chat (signed-in, session bound to its user)
  api/ai_routes.py            /ai/extract
  api/ai_booking_routes.py    /ai/book
  services/                   Booking, conversation, LLM, auth, security, analytics, notifications, integrations
  db/                         SQLAlchemy engine and models
frontend/                     Web UI: index.html, styles.css, app.js
scripts/seed_demo.py          Demo doctors, accounts and appointments
tests/test_auth.py            Access-control and chat tests
alembic/                      Database migrations
```

## Recent Changes

**Web UI**
- Browser UI served at `/ui/` with chat, booking, appointments, analytics, users and audit pages, light and dark themes, and phone layout.
- Chat quick replies for language, specialization, time preference and suggested times; booking confirmation card.
- Voice input and read-aloud replies in the chat.
- Daily schedule with day navigation, status filters, confirm dialogs and click-through to patient history.
- Analytics chart days open that day's schedule.

**Access control**
- Every endpoint requires sign-in except the public ones listed under Authentication.
- Public registration only creates the first admin; admins create, edit and disable accounts (`GET/POST/PATCH /auth/users`).
- Login lockout after repeated failures; sign-ins and failures are audited.
- A missing `APP_SECRET_KEY` no longer falls back to a known string.
- Chat sessions are bound to their user; patients book only for themselves through chat, `/book` and `/ai/book`.
- `/ai/book` no longer books for a hard-coded placeholder user.

**Backend**
- New endpoints: `GET /doctors`, `GET /appointments` (daily schedule), `GET /auth/setup`.
- Chat offers matching times once a time preference is chosen and returns them as `suggested_slots`.
- Chat skips the LLM for name, email and phone answers, and reports an offline LLM instead of failing.
- Chat no longer claims a confirmation email was sent when it was not.
- Analytics utilization now measures capacity used over the period instead of exceeding 100%.
- Email lookups at sign-in ignore letter case.
- SQLite works for local runs and tests.

**Tooling**
- `tests/test_auth.py`: 14 tests, including one that fails if any non-public route answers without a token.
- `scripts/seed_demo.py`: demo doctors, one account per role and sample appointments.

## Author

Sahil Bhadana
