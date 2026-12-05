# Alderbrook Donor Circle (CareRelay)

A volunteer blood donor network in the fictional town of Alderbrook. Volunteers are known by
a pseudonymous code (such as `DC-4F7`); the public sees only counts. When Alderbrook General
Hospital needs donors, it sends a signed call; the circle invites eligible volunteers, and a
volunteer's contact goes **only** to that hospital, **only** after the volunteer says yes.
Fictional demo, not medical advice.

- Website: https://donors.care.example.invalid (Vercel project `carerelay-donors`)
- Network URL: https://donors.care.example.invalid/alderbrook_donor_circle (front agent `donor_circle_assistant`)
- API: https://api.care.example.invalid/donors/api (same-origin `/donors/api/*` via `vercel.json`)

## Pages

| Page | What |
| --- | --- |
| `index.html` | Public information (About, Why give blood, How a call reaches you, Sessions, Become a donor in 3 steps ending at the patient hub), a staff sign-in and, after sign-in, a three-step workspace (Open requests, Match volunteers, Invite) with the board of donors ready now, plus the assistant (public mode until staff sign in). See `docs/ui-simplification.md` |
| `volunteer.html` | My invitations: volunteer code + manage code, answer yes/no. No assistant |
| `staff.html` | Redirects to the staff sign-in on the home page |

Shared rule modules in `js/` (`eligibility-rules.js`, `signup-rules.js`, `circle-board.js`,
`circle-data.js`) are used by the page, the bridge and the server. `js/circle-store.js`:
`LiveCircleStore` talks to the API; when it cannot be reached the page shows "Live data
unavailable, showing demo data" (`DemoCircleStore`: a fixed demo board and the session
pattern) and sign-up / invitations refuse with a reason.

## Network and actions (all `read`)

| Action | Wraps | Does |
| --- | --- | --- |
| `get_circle_state` | `CirclePage.getState` | today, eligible-donor counts by group and area, open calls (no refs), rules, facts, links |
| `check_eligibility` | `EligibilityRules.check` | from age, weight bracket, last donation date: eligible, reasons, next date. Stores nothing |
| `find_sessions` | `CirclePage.findSessions` | sessions for the next 28 days, optional area / from date |

Sign-up, invitation answers and the staff view are never agent actions (contacts and codes
never pass through an agent). The bridge (`bridge/bridge-actions.js`) shares all three reads
with `"*"`.

### Linked sites

| Partner | Network URL | Asked for |
| --- | --- | --- |
| Alderbrook Blood Centre | https://bloodbank.care.example.invalid/alderbrook_blood_centre | stock, centre facts (its bridge shares `get_centre_state`, `check_availability`) |
| Alderbrook Care Registry | https://registry.care.example.invalid/alderbrook_care_registry | is a provider verified |

Each call shows a consent card (partner name, host, first 140 characters of the request;
**Always allow** skips the card for that host until reload). The assistant is told never to
put names, contacts or codes in a request (the runtime does not filter it). The partner's
network runs in this browser on the visitor's key with only the reads its bridge shares; a
call costs more than the card's token estimate.

## Backend (`server/`)

| Endpoint | Access | Does |
| --- | --- | --- |
| `GET /donors/api/health` | public | 200 `{ok, service}` when the DB answers |
| `GET /donors/api/state` | public | `board` (eligible counts byGroup / byArea), `openCalls` (group, units, area, neededBy, urgency, invited, accepted), `volunteersRegistered` |
| `GET /donors/api/sessions` | public | sessions for 28 days (date, day, start, end, place, area, slots, slotsLeft) |
| `POST /donors/api/volunteers` | public | sign-up `{bloodGroup, area, birthYear, lastDonationDate?, availability[], contactMethod, contact, consent:true}` → 201 `{volunteerId, manageCode, eligibleNow, nextEligibleDate}` (manage code shown once, stored hashed) |
| `POST /donors/api/volunteers/invitations` | volunteer code + manage code | own invitations |
| `POST /donors/api/invitations/:id/respond` | manage code | `{manageCode, accept}` |
| `POST /donors/api/requests/inbox` | signed, verified `hospital` | the hospital's blood request (below) |
| `GET /donors/api/requests/:ref/status` | signed, same hospital | counts + released contacts (below) |
| `GET /donors/api/staff/requests` | `X-Staff-Code` | requests, replies by volunteer code, who got the contact |
| `POST /donors/api/requests/:ref/simulate-replies` | `X-Staff-Code` | demo: each pending invitation answers at random (about 2 in 3 yes) |

### Signed hospital messages

Sender check (copied from `sites/lab/server/src/jws.js`): `X-CareRelay-Provider` must be a
`verified` provider of type `hospital` in `GET https://api.care.example.invalid/registry/api/providers`
(cached 10 min), and `X-CareRelay-Signature` a compact JWS ES256 by its registered key
(`kid` must match). Otherwise 401 (403 for another provider type, 503 if the registry is unreachable).

**Inbox** — body exactly as `sites/hospital` sends it, signature over the exact body
(embedded or detached payload):
`{type: "carerelay.blood-request", requestRef, provider, providerName, bloodGroup, component, units, urgency, area, neededBy, sentAt}`
plus optional `alsoAccept: ["O-"]` (other donor groups). `provider` must equal the signer.
`area` is a district (`old-town`, `riverside`, `northgate`, `millbrook`, `eastfield`,
`harbour`, or its name) or anything else (such as `"Alderbrook"`) for the whole town.
`requestRef` is the idempotency key: **201** new, **200** same content again, **409** same
ref with other content; 422 for a bad field. Invites volunteers of the group who can give
today, district first, at least 3 per unit, at most 20. Answer:
`{ok, requestRef, received, invited, statusPath}`.

**Status** — `GET /donors/api/requests/<ref>/status` with headers
`X-CareRelay-Provider: hospital` and `X-CareRelay-Signature: <compact JWS ES256, kid provider-hospital-2026-11>`
whose (embedded) payload is the JSON text

```json
{"method":"GET","path":"/donors/api/requests/<ref>/status","iat":<unix seconds now>}
```

`path` must equal the request path, `iat` within ±300 s. Only the provider that sent the
request gets it (404 otherwise). Answer:
`{ok, requestRef, bloodGroup, units, neededBy, counts: {invited, pending, accepted, declined, expired}, released: [{volunteerId, bloodGroup, area, availability, contactMethod, contact, acceptedAt}], note}`.
Each release is recorded in `contact_releases`. When `PROVIDER_PRIVATE_JWK` is set, the
answer carries `X-CareRelay-Signature` (JWS over the exact answer body, kid
`provider-donors-2026-11`) and `X-CareRelay-Provider: donors`.

### Data and safety

- Tables: `volunteers` (code, group, area, birth year, last donation, deferred until,
  availability, contact method, contact, manage-code hash), `sessions`, `requests` (with the
  exact signed payload), `invitations` (invited/accepted/declined; expired is computed after
  `neededBy`), `contact_releases`. Created and seeded on start, idempotently.
- Seed: 40 volunteers; today 24 can give, only 2 AB- (`DC-7XA`, `DC-Q5D`) and 3 O-
  (`DC-4F7`, `DC-9KQ`, `DC-T2M`). Demo manage code of a seeded volunteer: `DEMO-` + the
  three characters after `DC-` (e.g. `DC-7XA` / `DEMO-7XA`). Contacts are fake (`+99 555 …`, `example.org`).
- Eligibility (demo): age 18–65, 50 kg+, 56 days since the last whole-blood donation, no running deferral.
- 8 KB JSON bodies, unknown fields refused, rate limits (120 requests and 10 public writes a
  minute per client, 60 writes a minute overall, 10 wrong staff codes a minute), CORS only
  for `https://donors.care.example.invalid` and `https://hub.care.example.invalid`, no error
  details, JSON logs without contacts or refs.
- `docker-compose.yml`: `api` + `db` (`postgres:16-alpine`); internal network
  `donors-internal`, subnet `172.31.5.0/24`, Postgres `pg_hba.conf` accepts TCP only from it,
  api reaches it as `donors-db` (alias only on that network).

Env: `DB_PASSWORD` (required), `PROVIDER_PRIVATE_JWK` (optional, signs status answers),
`STAFF_CODE` (demo value `an operator-supplied code (browser fixtures are separate)`; without it staff endpoints answer 503),
optional `ALLOWED_ORIGINS`, `REGISTRY_PROVIDERS_URL`, `PORT`.

```shell
cd sites/donors/server && npm ci && npm test   # API tests on an in-memory repository
```

## Build and test

```shell
node vendor/agentify-website/scripts/build_network.mjs sites/donors/alderbrook_donor_circle.hocon --manifest sites/donors/agent-manifest.json --check
node --test "sites/donors/tests/*.test.mjs"
node vendor/agentify-website/scripts/serve_site.mjs sites/donors --port 8080
```

Never edit `runtime/`, `alderbrook_donor_circle.network.json`, `agent-mcp.json`,
`.well-known/` or the two generated files in `bridge/` by hand.

## Limits

- Static runtime (patched nsdeploy copy); the LLM provider must allow CORS; the network file is public.
- Partner calls: at most 4 per message and 1 per partner, on the visitor's key.
- Age is from the birth year only. Session slots are information, not bookings.
- The staff code is one shared demo secret, not a staff sign-in.

