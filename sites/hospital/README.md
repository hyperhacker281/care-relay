# Alderbrook General Hospital (CareRelay demo site)

A fictional general hospital. The page shows the live emergency wait and beds free now,
the beds board by type and ward, departments and specialists, free outpatient clinic
slots (filtered by department, date and language), visiting hours and amenities, and a
staff view. An assistant built with the Open Agentic Web runtime runs in the visitor's
browser on the visitor's own LLM key. Everything here is made up and nothing is medical
advice.

Patients never book on this page: they book, list and cancel their own appointments in
the CareRelay patient hub, signed in with CareID; the hub calls this hospital's API with
the CareID token. This site is independent: everything it needs is in this folder.

See the [independent network setup](../../README.md) for your own domains, API routing, and generated credentials. Origins in these notes are examples.

## Run it

From the repository root (Node 22):

```shell
node vendor/agentify-website/scripts/serve_site.mjs sites/hospital --port 8080
```

Open http://127.0.0.1:8080/, then under **Ask Alderbrook General Hospital** open
**⚙ AI model settings** and paste a key. Without the server, the page shows the seed data
with the note "Live data unavailable, showing demo data", and the staff view says it needs
the server.

## Network and actions

Network URL: `https://hospital.care.example.invalid/alderbrook_general_hospital`, one agent,
`hospital_assistant`. All actions only read; there is no write or irreversible action.

| Action | Effect | Wraps |
| --- | --- | --- |
| `get_hospital_state` | read | `HospitalPage.getState`: today, ER wait, beds by type and ward, departments with specialists, insurers, facts, partner links |
| `get_amenities` | read | `HospitalPage.getAmenities`: parking (spaces free, fee), café, chapel, interpreters and languages, wheelchairs, wifi, pharmacy, visiting hours per ward |

`bridge/bridge-actions.js` shares all three reads with every origin (`"*"`): they are the
public facts the page shows, with no patient or appointment.

## Linked sites (partners)

The assistant may ask, each only after the visitor agrees on a consent card:

| Partner | Network URL | Asked for |
| --- | --- | --- |
| Alderbrook Blood Centre | https://bloodbank.care.example.invalid/alderbrook_blood_centre | blood stock, compatible groups |
| Alderbrook Donor Circle | https://donors.care.example.invalid/alderbrook_donor_circle | eligible donors by group |
| Meridian Health Mutual | https://insurer.care.example.invalid/meridian_health_mutual | what a plan covers (plan name only) |
| Alderbrook Care Registry | https://registry.care.example.invalid/alderbrook_care_registry | is a provider verified |

The card shows the partner's name, host and the first 140 characters of the request;
**Always allow** skips the card for that host until the page is reloaded. The assistant is
told never to put names, patient IDs, member numbers or other personal details in a
request, but the runtime does not filter it, so the visitor checks the card. The partner's
network runs in this browser on the visitor's key with only the reads its bridge shares; a
call costs more than the card's token estimate.

## Backend (`server/`)

The hospital's own API and Postgres. Public address
`https://api.care.example.invalid/hospital/api/...`; `vercel.json` rewrites
`/hospital/api/*` there.

| Endpoint | Access | Does |
| --- | --- | --- |
| `GET /hospital/api/health` | public | 200 when the database answers |
| `GET /hospital/api/state` | public | facts, ER wait, beds by type and ward, departments, specialists, amenities, insurers |
| `GET /hospital/api/slots?department=&date=&language=` | public | free slots (422 with a reason for a bad query) |
| `POST /hospital/api/appointments` `{slotId, patientId?}` | CareID `appointments:write` | book for yourself or a dependant (token `guardian_of` or the hospital's guardian record); one booked appointment per department; 409 if taken. Records whether the token had `claims:submit` |
| `GET /hospital/api/appointments` (also `/appointments/mine`) | CareID `records:read` | your and your dependants' appointments, with claim status |
| `POST /hospital/api/appointments/:id/cancel` | CareID `appointments:write` | cancel your own booked appointment (404 for anyone else's) |
| `POST /hospital/api/appointments/:id/complete` `{viaEmergency?, admitDays?, icuDays?, summary?, diagnosis?}` | staff | mark completed; store and push (signed, outbox) a `visit_note` or, after an admission, a `discharge` summary PDF and an `invoice` PDF to `POST /registry/api/records/inbox`, and one `basket.add` per line (`SPEC-VISIT` or `ER-VISIT`, plus `ADMIT-DAY`/`ICU-DAY` × days; documents: invoice + note) to the patient's claim basket. Nothing goes to the insurer directly (v2) |
| `GET doctor/formulary` (alias `staff/formulary`), `POST doctor/appointments/:id/prescriptions {items, validDays?, suggestedPharmacy?}` | `X-Doctor-Id` + `X-Doctor-Pin` | prescribing from the formulary (`server/src/formulary.js`, the same file as the clinic's): `items` are 1 to 6 `{medicine, strength, form, doseCode, unitsPerDose, days, note?}`, every value a formulary choice (422 naming the field, such as `items[0].days`, otherwise); the server computes `qty` and the dosage text and refuses free-text `dosage` or `qty` |
| `GET catalog`, `GET find?condition=`, `GET slots/earliest|day|check?speciality=&doctor=&date=&time=`, `GET wards` | public | v2 (clinic shape, used by the patient hub): departments with conditions treated, specialists, location; free times as slotIds; wards with free beds after reservations and bookable amenities |
| `POST bed-bookings` `{wardId, fromDate, toDate?, reason?, patientId?}`, `POST amenity-bookings` `{amenity, date, patientId?}` | CareID `appointments:write` | reserve a bed (not ICU) → `{booking, needs, share}`; book an amenity (paid ones push an invoice + basket item) |
| `PATCH appointments/:id` or `PATCH bed-bookings/:code` `{grantCode}` | CareID `appointments:write` | the share grant made in the hub |
| `POST referrals/inbox` | signed by a verified clinic | `carerelay.referral` from Willow Street; stored once; the patient is notified via the registry ("… referred you to … Book a visit?") |
| `POST /hospital/api/blood-requests` `{bloodGroup, component, units, urgency, wardId?}` | staff | store the request (ref `AGH-BR-…`); emergency/urgent also go signed to `POST /donors/api/requests/inbox` |
| `GET /hospital/api/staff/overview` | staff | appointments, old claims log, blood requests, v2 visits/invoices, referrals, bed bookings, outbox |
| `POST /hospital/api/staff/er` `{waitMinutes, patientsWaiting}`, `POST /hospital/api/staff/wards/:id` `{occupied, cleaning}` | staff | update the ER wait and a ward's beds |
| `POST /hospital/api/staff/reset-demo` | staff | put this site's own tables back to the demo start in one transaction (wards, ER, amenities, slots, seeded appointments; claims and blood requests cleared) |

- **CareID**: ES256 compact JWS checked against the registry JWKS
  (`https://api.care.example.invalid/registry/api/jwks`, cached 10 min): `iss`, `aud`
  `carerelay`, `exp`, `scope`.
- **Staff**: header `X-Staff-Code` = env `STAFF_CODE` (compared in constant time; 10 wrong
  codes a minute per client, then 429). Without `STAFF_CODE`, staff endpoints answer 503.
  Demo value for the hackathon deployment: `an operator-supplied code (browser fixtures are separate)`. The page never shows it.
- **Signed messages**: body = the exact JSON stored in the outbox; headers
  `X-CareRelay-Signature` (compact JWS ES256 over that body, `kid`
  `provider-hospital-2026-11`, key `PROVIDER_PRIVATE_JWK`) and `X-CareRelay-Provider: hospital`.
  Claim body: `{type: "carerelay.claim", claimCode, provider, providerName, patientId,
  memberNumber, insurer, plan, serviceDate, services: [{code, quantity, unitCents,
  amountCents}], totalCents, currency: "EUR", reference, sentAt}`. Donor request body:
  `{type: "carerelay.blood-request", requestRef, provider, providerName, bloodGroup,
  component, units, urgency, area: "Alderbrook", neededBy, sentAt}`. Receivers should treat
  `claimCode` / `requestRef` as the idempotency key.
- **Outbox**: the first send is tried at once (the staff answer waits up to 6 s); a failed
  one stays `queued` and is retried every 30 s round with backoff (1, 2, 4 … 30 min), and
  after 10 tries is `failed`. Without `PROVIDER_PRIVATE_JWK` messages stay `queued`
  ("signing key not configured"). The staff view shows each status.
- Tables: `departments`, `specialists`, `wards` (bed type, total/occupied/cleaning, visiting
  hours), `er_status`, `amenities`, `insurers`, `patient_registrations` (insurer plan,
  member number, guardian), `slots` (made for the next 21 days, refreshed every 6 h),
  `appointments` (booked/completed/cancelled; one active per slot by a partial unique
  index), `claims` (the claims sent log and outbox), `blood_requests` (with donor outbox).
  Created and seeded on start, idempotently, with three demo appointments.
- Safety: 8 KB JSON bodies, unknown fields refused, rate limits (120 requests and 20 writes a
  minute per client), CORS only for `https://hospital.care.example.invalid` and
  `https://hub.care.example.invalid`, no error details in answers, JSON logs without
  patient data.
- `docker-compose.yml`: `api` and `db` (`postgres:16-alpine`). The internal network
  `hospital-internal` has subnet `172.31.2.0/24`; Postgres's own `pg_hba.conf` accepts TCP
  only from it, and the api reaches it as `hospital-db`, an alias that exists only there.

Env: `DB_PASSWORD` (required), `PROVIDER_PRIVATE_JWK`, `STAFF_CODE`; optional
`ALLOWED_ORIGINS`, `CARERELAY_API_HOST`, `REGISTRY_JWKS_URL`, `REGISTRY_PROVIDERS_URL`, `INSURER_INBOX_URL`,
`DONORS_INBOX_URL`.

```shell
cd sites/hospital/server && npm ci && npm test   # API tests on an in-memory repository
```

## Build and test

```shell
node vendor/agentify-website/scripts/build_network.mjs sites/hospital/alderbrook_general_hospital.hocon --manifest sites/hospital/agent-manifest.json --check
node --test "sites/hospital/tests/*.test.mjs"
```

Never edit `runtime/`, `alderbrook_general_hospital.network.json`, `agent-mcp.json`,
`.well-known/` or the two generated files in `bridge/` by hand.

## Limits

- Static runtime with a patched copy of nsdeploy's runtime; the LLM provider must allow
  browser (CORS) calls; the network file is public.
- The staff code is a single shared demo secret, not a staff sign-in.
- Partner calls run on the visitor's key: at most 4 per message and 1 per partner.
