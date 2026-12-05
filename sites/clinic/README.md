# Willow Street Family Clinic (CareRelay demo site)

A fictional GP practice in Alderbrook: three GPs and a nurse practitioner. The page shows
the clinicians (role, days, languages, special interests) and services, a free-slot
finder, opening hours and what to do when the clinic is closed (Oakfield 24h Pharmacy,
the hospital's Emergency Department), how repeat prescriptions work, and a staff view.
An assistant built with the Open Agentic Web runtime runs in the visitor's browser on the
visitor's own LLM key. Everything here is made up and nothing is medical advice.

Patients never book or see records on this page: they do that in the CareRelay patient
hub, signed in with CareID; the hub calls this clinic's API with the CareID token. This
site is independent: everything it needs is in this folder.

See the [independent network setup](../../README.md) for your own domains, API routing, and generated credentials. Origins in these notes are examples.

## Run it

From the repository root (Node 22):

```shell
node vendor/agentify-website/scripts/serve_site.mjs sites/clinic --port 8080
```

Open http://127.0.0.1:8080/, then under **Ask Willow Street Family Clinic** open
**⚙ AI model settings** and paste a key. Without the server, the page shows the seed data
with the note "Live data unavailable, showing demo data"; the staff view then works on
that demo data and sends nothing.

## Network and actions

Network URL: `https://clinic.care.example.invalid/willow_street_clinic`, one agent,
`clinic_assistant`. Every action only reads; there is no write or irreversible action.

| Action | Effect | Wraps |
| --- | --- | --- |
| `get_clinic_state` | read | `ClinicPage.getState`: address, phone, hours, after-hours advice with links, clinicians, services and prices, lab tests, how booking and repeat prescriptions work, pharmacies, partner links. No patient records |
| `find_care` | read | `ClinicPage.findCare`: which specialities treat a condition, with clinicians, price and `needs`; flags emergency words |
| `list_doctors` | read | `ClinicPage.listDoctors`: clinicians (speciality, languages, bio), clinic address and coordinates |
| `earliest_slots` | read | `ClinicPage.earliestSlots`: earliest stored free slots per clinician (`doctorId?`, `speciality?`, `count?`) |
| `slots_on_date` | read | `ClinicPage.slotsOnDate`: free slots on a date (today to +20 days) |
| `check_time` | read | `ClinicPage.checkTime`: is date+time free; else the nearest free times that day |

`bridge/bridge-actions.js` shares every read with every origin (`"*"`): they are the public
facts the page shows, so the hub's assistant can ask "who treats X, when is it free".

## Linked sites (partners)

The assistant may ask, each only after the visitor agrees on a consent card:

| Partner | Network URL | Asked for |
| --- | --- | --- |
| Linden Pharmacy | https://pharmacy-linden.care.example.invalid/linden_pharmacy | is a medicine (name, strength, form, quantity) in stock |
| Harbourside Chemist | https://pharmacy-harbour.care.example.invalid/harbourside_chemist | same |
| Oakfield 24h Pharmacy | https://pharmacy-oakfield.care.example.invalid/oakfield_24h_pharmacy | same; asked first at night |
| Clearpath Diagnostics | https://lab.care.example.invalid/clearpath_diagnostics | test preparation, when it can take a test |
| Alderbrook Care Registry | https://registry.care.example.invalid/alderbrook_care_registry | is a provider verified |

The card shows the partner's name, host and the first 140 characters of the request;
**Always allow** skips the card for that host until the page is reloaded. The assistant
is told never to put names, patient IDs or other personal details in a request, but the
runtime does not filter it, so the visitor checks the card. The partner's network runs in
this browser on the visitor's key, with only the reads its bridge shares; a call costs
more than the card's token estimate.

## Backend (`server/`)

The clinic's own API and Postgres. Public address
`https://api.care.example.invalid/clinic/api/...`; `vercel.json` rewrites `/clinic/api/*`
there.

| Endpoint | Access | Does |
| --- | --- | --- |
| `GET /clinic/api/health` | public | 200 when the database answers |
| `GET /clinic/api/state` | public | clinicians, services, opening hours, after-hours advice, partners |
| `GET /clinic/api/slots?date=YYYY-MM-DD&type=&doctor=` | public | free slots with `slotId` (422 with a reason for a bad query or a date outside tomorrow…+28 days) |
| `POST /clinic/api/visits` `{slotId, reasonCategory, patientId?}` | CareID `appointments:write` | book for yourself or a dependant; 409 if the slot is taken. Records whether the token had `claims:submit` |
| `GET /clinic/api/me`, `me/visits`, `me/prescriptions`, `me/lab-orders`, `me/repeat-requests` | CareID `records:read` | your and your dependants' records (prescriptions and lab orders with `delivery` status) |
| `POST /clinic/api/prescriptions/:code/send` `{pharmacy}` | CareID `prescriptions:send` | `pharmacy` is `pharmacy-linden`, `pharmacy-harbour` or `pharmacy-oakfield`; marks it sent and POSTs it signed to that pharmacy. 409 if already sent |
| `POST /clinic/api/lab-orders/:code/send` (empty body) | CareID `consent:share` | POSTs the order signed to Clearpath. 409 if already sent |
| `POST /clinic/api/repeat-requests` `{medicine, note?, fromPrescription?, patientId?}` | CareID `prescriptions:send` | store a repeat request |
| `POST /clinic/api/visits/:id/complete` `{patientNotes?}` | staff | complete a booked visit and send its signed `GP-VISIT` bill (`basket.add`) to the patient's claim basket at the registry. No direct claim to the insurer any more (care-v2 rule 4) |
| `GET /clinic/api/staff/overview` | staff | visits, prescriptions (where each was sent), lab orders, repeat requests, outbound log |
| `POST /clinic/api/staff/reset-demo` | staff | puts visits, prescriptions, lab orders and repeat requests back to the demo start and clears the outbound log, in one transaction |
| `POST /clinic/api/outbound/:id/retry` | staff | send a queued or failed message again now |

- **CareID**: ES256 compact JWS checked against the registry JWKS
  (`https://api.care.example.invalid/registry/api/jwks`, cached 10 min): `iss`, `aud`
  `carerelay`, `exp`, `scope`. Guardians: the token's `guardian_of` and the clinic's own
  register (CR-1003 → CR-1004).
- **Staff**: header `X-Staff-Code` = env `STAFF_CODE` (constant-time compare; 10 wrong codes
  a minute per client, then 429; without `STAFF_CODE`, 503). Demo value for the hackathon
  deployment: `an operator-supplied code (browser fixtures are separate)`, which the page's staff view shows openly as the demo
  code.
- **Signed messages** (same pattern as the hospital): body = the exact JSON stored in the
  outbox; headers `Content-Type: application/json`, `X-CareRelay-Signature` (compact JWS
  ES256 over that exact body: header `{"alg":"ES256","kid":"provider-clinic-2026-11"}`,
  payload = the body bytes, base64url) and `X-CareRelay-Provider: clinic`. Any 2xx counts
  as delivered. Receivers should treat the code (`rxCode`, `orderCode`, `claimCode`) as the
  idempotency key: a retry sends the same body again.

  `POST https://api.care.example.invalid/<pharmacy-key>/api/prescriptions/inbox`:

  ```json
  {
    "type": "carerelay.prescription",
    "rxCode": "WS-RX-7F3K",
    "provider": "clinic",
    "providerName": "Willow Street Family Clinic",
    "pharmacy": "pharmacy-harbour",
    "patientId": "CR-1001",
    "prescriber": {"id": "dr-okafor", "name": "Dr Amara Okafor", "role": "GP"},
    "issued": "2026-11-18",
    "validUntil": "2027-02-18",
    "medicines": [{"name": "Atorvastatin", "strength": "20 mg", "form": "tablets", "quantity": 28, "dosageText": "One tablet at night."}],
    "sentAt": "2026-11-24T10:00:00.000Z"
  }
  ```

  `POST https://api.care.example.invalid/lab/api/orders/inbox`:

  ```json
  {
    "type": "carerelay.lab-order",
    "orderCode": "WS-LAB-3Q8M",
    "provider": "clinic",
    "providerName": "Willow Street Family Clinic",
    "patientId": "CR-1001",
    "tests": ["LAB-LIPID"],
    "clinicalNote": "Fasting lipid profile after starting atorvastatin.",
    "orderedBy": {"id": "dr-okafor", "name": "Dr Amara Okafor", "role": "GP"},
    "sentAt": "2026-11-24T10:00:00.000Z"
  }
  ```

  `POST https://api.care.example.invalid/registry/api/basket/inbox` (replaces the old direct
  insurer claim): `{type: "basket.add", patientId, providerRef: "WS-CL-…", serviceCode: "GP-VISIT",
  description, amountCents: 4500, serviceDate}`.
- **Outbox**: the first send is tried at once (the answer waits up to 6 s); a failed one
  stays `queued` and is retried every 30 s round with backoff (1, 2, 4 … 30 min), and after
  10 tries is `failed`. Without `PROVIDER_PRIVATE_JWK` messages stay `queued` ("signing key
  not configured"). The staff view shows each status, with "Send again now".
- Tables: `patients` (the clinic's register: insurer plan, member number, guardian),
  `doctors`, `doctor_sessions` (weekly slots by type), `visits` (booked/completed/cancelled,
  one active per slot by a partial unique index, notes the patient sees, claim consent and
  code), `prescriptions` + `prescription_items` (issued/sent/dispensed, sent_to),
  `lab_orders` (ordered/sent), `repeat_requests`, `outbound_messages` (outbox and log).
  Created and seeded on start, idempotently: CR-1001 has prescription `WS-RX-7F3K`
  (Atorvastatin 20 mg ×28, not sent) and lab order `WS-LAB-3Q8M` (LAB-LIPID, not sent);
  CR-1003 has repeat request `WS-RR-6T4P`; CR-1004 a past visit; CR-1002 and CR-1003
  booked visits staff can complete.
- Safety: 8 KB JSON bodies, unknown fields refused, rate limits (120 requests and 20 writes
  a minute per client), CORS only for `https://clinic.care.example.invalid` and
  `https://hub.care.example.invalid`, no error details in answers, JSON logs without
  patient data.
- `docker-compose.yml`: `api` and `db` (`postgres:16-alpine`). The internal network
  `clinic-internal` has subnet `172.31.3.0/24`; Postgres's own `pg_hba.conf` accepts TCP
  only from it, and the api reaches it as `clinic-db`, an alias that exists only there.

Env: `DB_PASSWORD` (required), `PROVIDER_PRIVATE_JWK`, `STAFF_CODE`; optional
`ALLOWED_ORIGINS`, `CARERELAY_API_HOST` (base for every inbox and the JWKS),
`REGISTRY_JWKS_URL`.

```shell
cd sites/clinic/server && npm ci && npm test   # API tests on an in-memory repository
```

## Care v2 (docs/care-v2.md step 2)

Shared rules: `js/clinic-v2.js` (clinic location, 6 specialities with `conditions`,
`needs`, slot generation, search). Page: `js/care-finder.js` ("Who can help with…?":
condition search, earliest times as date/time chips, "Other date" picker per clinician)
and `js/doctor-portal.js` (Doctors' portal). Server: `src/v2-service.js`, `src/v2-tables.js`
(idempotent `CREATE TABLE IF NOT EXISTS` / `ADD COLUMN IF NOT EXISTS`; the outbox kind
check is widened), `src/pins.js` (scrypt PIN hashes), `src/pdf.js` (one-page invoice PDF).

| Endpoint | Access | Does |
| --- | --- | --- |
| `GET catalog`, `find?condition=`, `slots/earliest`, `slots/day?date=`, `slots/check?date=&time=` | public | as the actions above; slots are stored (3 weeks, topped up daily; about 1 in 4 seeded as booked by others) |
| `POST appointments {slotId, reason?, patientId?}` | CareID `appointments:write` | slot open → booked (atomic); returns `appointment`, the speciality's `needs` and `share` {granteeKey, purpose, appointmentRef} for the hub's share card |
| `PATCH appointments/:code {grantCode}`, `POST appointments/:code/cancel` | CareID `appointments:write` | store the registry grant code; cancel (slot opens again) |
| `GET me/appointments` | CareID `records:read` | own and dependants' appointments |
| `GET doctor/me`, `doctor/today?date=`, `doctor/appointments/:code` | `X-Doctor-Id` + `X-Doctor-Pin` | the day's list; an appointment with what was written and `shared`: fetched from the registry with a signed GET (`{"method":"GET","path","iat"}`) only when the grant is approved, else `none`/`not_shared` and no data |
| `POST doctor/appointments/:code/note {summary, diagnosis?}` | doctor | new version each time → `record.push` `visit_note` (issuerRef `<code>-NOTE`) |
| `POST …/lab-orders {tests, mode, note?}` | doctor | `patient_arranges`: `record.push lab_order`; `doctor_booked`: also a signed `lab.booking` (outbox, kind `lab_order`) to Clearpath's `POST /lab/api/bookings/inbox` with a proposed booking code (`lab_booking_ref`, `CPB-…`), `lab_key` = `lab`; the lab holds a slot as `awaiting_patient` and sends the `grant.request` ("… booked Clearpath for you … Share data?") |
| `GET doctor/formulary` (alias `staff/formulary`) | doctor | the formulary (`server/src/formulary.js`, 31 medicines, the same names and strengths the three pharmacies stock): medicines, forms, strengths, dose codes (`OD-AM`, `NOCTE`, `BD`, `TDS`, `QDS`, `PRN-6H`, `PRN-8H`, `WEEKLY`, `EMERGENCY`, `LOW-SUGAR`), units per dose, duration choices (3, 5, 7, 10, 14, 28, 30, 60, 90 days) |
| `POST …/prescriptions {items, validDays?, suggestedPharmacy?}`, `PUT doctor/prescriptions/:code` | doctor | `items` are 1 to 6 `{medicine, strength, form, doseCode, unitsPerDose, days, note?}` (note up to 120 characters), every value chosen from the formulary (422 naming the field, such as `items[0].doseCode`, otherwise). The server computes the quantity (doses per day x unitsPerDose x days, by the form's pack rule) and the dosage text ("One tablet, twice a day for 7 days"); free-text `dosage`, `qty` or `quantity` is refused. Then `record.push prescription` (version 2… on edit while unsent); the patient still sends it to a pharmacy with the signed send |
| `POST …/referrals {toKey: "hospital", speciality, urgency, note}` | doctor | `record.push referral` + signed `carerelay.referral` to `/hospital/api/referrals/inbox` (until the hospital has it, the outbox retries quietly) |
| `POST …/invoice {lines?}` | doctor | once per visit, marks it `done`: `record.push invoice` with a PDF + one `basket.add` per line (recordRefs = invoice code). Never to the insurer |
| `POST …/blood-requests {bloodGroup, component, units, urgency: normal\|emergency}` | doctor | the hospital's signed `carerelay.blood-request` to the Donor Circle inbox (normal → `routine`). Donor Circle accepts only hospital senders today, so clinic requests stay queued until it accepts clinics |

Doctor demo PINs (on the demo band): Okafor 8801, Lindqvist 8802, Raman 8803, Dubois 8804,
Hale 8805, Brandt 8806, Osei 8807. Wrong PINs share the staff-code failure limit.
`staff/reset-demo` also restores the v2 seed (slots, today's six demo appointments, no
notes, orders or invoices). No new env vars.

## Build and test

```shell
node vendor/agentify-website/scripts/build_network.mjs sites/clinic/willow_street_clinic.hocon --manifest sites/clinic/agent-manifest.json --check
node --test "sites/clinic/tests/*.test.mjs"
```

Never edit `runtime/`, `willow_street_clinic.network.json`, `agent-mcp.json`,
`.well-known/` or the two generated files in `bridge/` by hand.

## Hosting

`vercel.json` sends `Access-Control-Allow-Origin: *` on the public agent files and the CSP
on `runtime/sandbox-worker.js`, nothing blocks framing of `bridge/`, and `/clinic/api/*`
is rewritten to the API host.

## Limits

- Static runtime with a patched copy of nsdeploy's runtime; the LLM provider must allow
  browser (CORS) calls; the network file is public.
- The staff code is a single shared demo secret shown on the page, not a staff sign-in:
  anyone can complete a booked visit, which puts a real (demo) bill in the patient's claim basket.
- Prescription status `dispensed` is only seeded: no pharmacy reports back yet.
- Partner calls run on the visitor's key: at most 4 per message and 1 per partner, so the
  three pharmacies fit in one message.
