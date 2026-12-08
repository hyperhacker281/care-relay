# CareRelay network contract

Every CareRelay site is an independent organisation: its own folder (`sites/<site>/`), its own
website (Vercel project `carerelay-<site>`), its own API and its own Postgres (the deployment platform app, VM),
its own data structure, pages and agent network. **No site imports code or data from another
site's folder.** Copy a pattern if you need it. What the sites share is only this contract.

All organisations are fictional and live in the fictional town of Alderbrook. Demo only, no
real brands, no country-specific systems, not medical advice. Currency: EUR (€), shown as "€12.40".

`api.carerelay.example` is a placeholder: replace it with the hostname of the API you deploy.

## 1. Sites, addresses, networks

| Site key | Organisation | Website origin | API base (public) | Network name (front agent) |
| --- | --- | --- | --- | --- |
| `registry` | Alderbrook Care Registry (trust registry + CareID patient verification) | https://carerelay-registry.vercel.app | /registry/api | `alderbrook_care_registry` (`registry_assistant`) |
| `hospital` | Alderbrook General Hospital | https://carerelay-hospital.vercel.app | /hospital/api | `alderbrook_general_hospital` (`hospital_assistant`) |
| `clinic` | Willow Street Family Clinic | https://carerelay-clinic.vercel.app | /clinic/api | `willow_street_clinic` (`clinic_assistant`) |
| `bloodbank` | Alderbrook Blood Centre (LIVE) | https://carerelay-bloodbank.vercel.app | /bloodbank/api | `alderbrook_blood_centre` (`blood_centre_assistant`) |
| `donors` | Alderbrook Donor Circle | https://carerelay-donors.vercel.app | /donors/api | `alderbrook_donor_circle` (`donor_circle_assistant`) |
| `pharmacy-linden` | Linden Pharmacy (small independent, compounding, counselling) | https://carerelay-pharmacy-linden.vercel.app | /pharmacy-linden/api | `linden_pharmacy` (`linden_pharmacist`) |
| `pharmacy-harbour` | Harbourside Chemist (larger shop, home delivery, click & collect) | https://carerelay-pharmacy-harbour.vercel.app | /pharmacy-harbour/api | `harbourside_chemist` (`harbourside_pharmacist`) |
| `pharmacy-oakfield` | Oakfield 24h Pharmacy (open all night, emergency supply, shortages list) | https://carerelay-pharmacy-oakfield.vercel.app | /pharmacy-oakfield/api | `oakfield_24h_pharmacy` (`oakfield_pharmacist`) |
| `lab` | Clearpath Diagnostics | https://carerelay-lab.vercel.app | /lab/api | `clearpath_diagnostics` (`lab_assistant`) |
| `insurer` | Meridian Health Mutual | https://carerelay-insurer.vercel.app | /insurer/api | `meridian_health_mutual` (`insurer_assistant`) |
| `hub` | CareRelay patient hub | https://carerelay-hub.vercel.app | none (browser only) | `carerelay_patient_hub` (`care_coordinator`) |

- Public API host: `https://api.carerelay.example`. A site's server serves **under its own
  prefix** (e.g. `/hospital/api/health`), no prefix stripping. The website reaches it same-origin
  through a `vercel.json` rewrite `/<site>/api/:path*` → `https://api.carerelay.example/<site>/api/:path*`.
- Network URL of a site = `<origin>/<network name>` (agent-manifest.json at the site root).
- Every server has `GET /<site>/api/health` → `{"ok":true,"service":"..."}` (200 only when its DB answers).

## 2. Demo patients (same IDs everywhere; each site seeds only ITS OWN records about them)

| Patient ID | Name | Date of birth | Blood group | Insurer plan |
| --- | --- | --- | --- | --- |
| CR-1001 | Alex Morgan | 1984-03-12 | AB- | Meridian Silver, member MHM-55102 |
| CR-1002 | Sam Lee | 1991-07-30 | O+ | Meridian Gold, member MHM-55217 |
| CR-1003 | Maria Rossi | 1958-11-02 | A+ | Meridian Basic, member MHM-55388 |
| CR-1004 | Jonas Weber | 2015-05-21 (child; guardian = CR-1003) | B- | Meridian Gold, member MHM-55401 |

Demo sign-in (CareID, on the registry): username = patient ID, password = `demo-<last name lowercase>`
(e.g. `CR-1001` / `demo-morgan`). Shown openly on the registry page as demo credentials.

**Default state: clean.** A fresh start (and `staff/reset-demo`, and `demo/clear`) holds only
each site's organisation data and ONE patient account, `CR-1001` / `demo-morgan`, with name and
date of birth only (no address, insurer, items or records); CR-1002..1004 do not exist. Every
site with a server has public `POST /<site>/api/demo/load` (organisation data + the full patient
demo seed in the table above) and `POST /<site>/api/demo/clear` (back to the clean default), with
a `{}` JSON body, 5 a minute per IP, callable from the site's own origin and the hub. The hub's
"Load demo data" / "Clear demo data" control calls all ten at once. A server start never wipes
a live database and never seeds patient data.

## 3. Verification

### 3a. CareID (patients)
- The registry API issues a **CareID token**: compact JWS, `alg` `ES256`, header `kid`.
  Payload: `iss` = `https://carerelay-registry.vercel.app`, `sub` = patient ID, `name`,
  `scope` (array, see below), `aud` = `"carerelay"`, `iat`, `exp` (15 minutes), `jti`.
- Scopes: `records:read` (see own records at any provider), `appointments:write`,
  `prescriptions:send`, `claims:submit`, `consent:share` (let a provider pass data to another provider).
- Public keys: `GET https://api.carerelay.example/registry/api/jwks` → `{"keys":[JWK...]}`
  (also published statically on the registry site as `/.well-known/jwks.json`).
- Provider servers verify tokens with Node `crypto` against the JWKS (cache 10 min), check
  `iss`, `aud`, `exp`, `scope`. A request for private data **must** carry
  `Authorization: Bearer <CareID token>` and only returns records whose patient = `sub`
  (a guardian may read a dependant's records: `CR-1003` → `CR-1004`).
- The token lives only in the **patient hub page's own code** (sessionStorage), never in an
  LLM prompt, a tool argument, a tool result or a partner request. Hub site actions call
  provider APIs directly with it.

### 3b. Providers (organisations)
- Each provider server owns an **ES256 key pair** (private key in the deployment platform's environment, `PROVIDER_PRIVATE_JWK`,
  generated at deploy; the public JWK is registered in the registry DB).
- Registry `GET /registry/api/providers` → list of
  `{ key, name, type, origin, networkUrl, apiBase, licenceId, status: "verified"|"suspended", publicJwk }`
  plus `GET /registry/api/providers/verify?origin=<origin>` → `{verified, provider}`.
- **Server-to-server messages** (prescriptions, lab orders, claims, blood requests) are sent as a
  JSON body plus header `X-CareRelay-Signature: <compact JWS ES256 over the exact body, kid = provider key>`
  and `X-CareRelay-Provider: <site key>`. The receiver looks the sender up in the registry,
  checks `status: "verified"` and the signature, and refuses otherwise (401).
- Server-to-server calls use the public API host (`https://api.carerelay.example/<site>/api/...`).

## 4. Cross-organisation flows

| From → To | How | Content (never more than needed) |
| --- | --- | --- |
| hub → any provider (public) | agent-to-agent partner call (consent card) | stock, slots, prices, coverage rules |
| hub → any provider (private, own records) | hub site action → provider API with CareID token | that patient's appointments, prescriptions, lab reports, claims |
| clinic → pharmacy | clinic server → pharmacy `POST /<pharmacy>/api/prescriptions/inbox` (signed) after the patient picks the pharmacy (CareID `prescriptions:send`) | rx code, patient ID, medicines (name, strength, qty, dosage text), prescriber, valid until |
| clinic → lab | clinic server → lab `POST /lab/api/orders/inbox` (signed) | order code, patient ID, tests, clinical note (short) |
| hospital/clinic/lab/pharmacy → insurer | **never** (docs/care-v2.md rule 4, which wins). A provider posts its bill as a copy to the registry's claim basket (`basket.add`); only the patient sends a claim, from the registry (`claim.submit`, registry-signed). The insurer refuses a claim from a provider with 403 | n/a |
| hospital → bloodbank | agent partner call (availability) + existing bloodbank reservation (registered hospital id `alderbrook-general`) | group, component, units, urgency, request ref |
| hospital → donors | agent partner call + donors `POST /donors/api/requests/inbox` (signed) | group, units, area, needed by. Donors answer yes/no; contact only after the donor agrees |
| pharmacy ↔ pharmacy | each pharmacy network lists the other two as partners; public stock read shared with `"*"` | "who has X in stock, price, alternatives" |
| anyone → registry | agent partner call or API | is this origin a verified provider? |

### 4b. Agent mesh (agent-to-agent, verified only)

- Every site's page gate (`js/partner-gate.js`, a copy per site) asks
  `GET /registry/api/providers/verify?origin=<partner origin>` (cache 10 min) before each partner
  call and refuses a partner that is not `verified`. The hub keeps its provider-list gate (10 min).
- Public reads stay shared with `"*"`. A bridge action that holds or changes something is shared only
  with the relations below (static `callerOrigins`), and its handler re-checks the caller origin with
  the registry before acting.
- Person-specific work needs a verified person on that page (the hub's CareID, or a signed-in
  doctor/staff with a CareID patient's booking open). Partner requests carry only a non-personal
  reference `REF-XXXXXX`; never a token, name, patient ID or booking code.
- Shared write `hold_slot {slotId, date, ref}` → `POST /<site>/api/holds` (30-minute hold, hidden from
  slot reads): clinic ← hospital, lab; hospital ← clinic, lab; lab ← clinic, hospital. The patient
  turns a hold into a booking: `POST appointments` (lab: `me/bookings`) with `{slotId, ref}` succeeds
  while the hold is active and ends it; without the hold's REF a held slot is refused (409).
- Shared write `hold_items {items, ref}` → `POST /pharmacy-<x>/api/holds` (packs held 2 h, off
  `check_list` and dispensing): each pharmacy ← clinic, hospital. `check_list` stays `"*"`.
- Shared write `reserve_units {recipientGroup, unitGroup, component, units, urgency, ref}` (blood
  centre bridge → `POST /bloodbank/api/reservations`): ← hospital, clinic. The caller's origin picks
  the registered site (`alderbrook-general`, `willow-street-clinic`); the REF is the request reference.
- Shared write `post_request {group, units, area?, neededBy, urgency, ref}` → `POST /donors/api/mesh/requests`:
  ← hospital, clinic. It creates the same request as the signed `requests/inbox` (same service code).
- Shared read `coverage_rules {plan, serviceCodes?}` (insurer, `"*"`): covered %, fixed fee, annual
  limit, pre-approval and the documents a claim needs per service code. Plan rules only.
- The registry is the verifier: it calls no partner, and its `verify_origin` (`"*"`) answers every
  agent with verified, name, type and status.

| Site | Partners (agent tools) |
| --- | --- |
| hub | registry, clinic, hospital, lab, 3 pharmacies, insurer, bloodbank, donors |
| clinic | registry, lab, hospital, 3 pharmacies, bloodbank, donors |
| hospital | registry, clinic, lab, 3 pharmacies, bloodbank, donors, insurer |
| lab | registry, clinic, hospital, insurer |
| registry | none (the verifier) |
| pharmacies (each) | registry, the other 2 pharmacies, clinic, hospital |
| insurer | registry, clinic, hospital, lab |
| bloodbank | registry, donors, hospital, clinic |
| donors | registry, bloodbank, hospital, clinic |

Service codes (shared vocabulary, used in claims and coverage):
`GP-VISIT` (€45), `SPEC-VISIT` (€90), `ER-VISIT` (€160), `ADMIT-DAY` (€420/day), `ICU-DAY` (€1,450/day),
`LAB-CBC` (€18), `LAB-LIPID` (€24), `LAB-HBA1C` (€22), `LAB-XRAY-CHEST` (€55), `LAB-MRI-KNEE` (€310),
`RX-DISPENSE` (€4.50 fee + medicine price), `BLOOD-UNIT` (€0, covered).

## 5. Each site must have

- Folder `sites/<site>/` built with `vendor/agentify-website/SKILL.md` (runtime copied unchanged,
  `build_network.mjs --check` OK, tests from templates passing with `node --test "sites/<site>/tests/*.test.mjs"`),
  Node at `~/apps/carerelay/.tools/node/bin`.
- Its **own** data model and pages that fit what that organisation really does (not a copy of
  another site), a distinctive but clinical look of its own, the demo banner, a working page
  without the assistant.
- `sites/<site>/server/`: Node 22 API (`pg` only dep) + `docker-compose.yml` with `api` and `db`
  (postgres:16-alpine), modelled on `sites/bloodbank/server` but its own schema and code.
  DB isolation: give the internal network a fixed subnet `10.250.<N>.0/24` (N below) and make
  Postgres accept connections **only** from that subnet (custom `pg_hba.conf` via init script or
  `command: postgres -c hba_file=...`), so the platform-added proxy network cannot reach it.
  The api must connect through a **network alias that exists only on the internal network**
  (`db` service: `networks: { <site>-internal: { aliases: [<site>-db] } }`, api `DB_HOST: <site>-db`);
  the plain service name `db` resolves to the deployment platform network first and is refused.
  N: registry 1, hospital 2, clinic 3, bloodbank 4, donors 5, pharmacy-linden 6,
  pharmacy-harbour 7, pharmacy-oakfield 8, lab 9, insurer 10.
- Env from the deployment platform: `DB_PASSWORD`, `PROVIDER_PRIVATE_JWK` (providers), `REGISTRY_SIGNING_JWK` (registry only).
  Server tests run without Postgres (in-memory repository).
- Website store falls back to demo data with a visible note when its API is unreachable.
- `vercel.json`: rewrite above + the static-hosting headers from the skill; `.vercelignore` with `server/` and `tests/`.
- Rate limit, 8 KB JSON body limit, input validation, no stack traces, CORS allow-list =
  its own origin + `https://carerelay-hub.vercel.app` (hub reads private data with CareID).
- README in the site folder. Commit only your own folder; `git pull --rebase` before `git push`.

## 6. Keys

- `docs/public-keys.json`: the public ES256 JWK of every provider and the registry's CareID key
  (`kid` = `provider-<site>-2026-11` / `careid-registry-2026-11`). The registry copies it into
  its own seed (`sites/registry/server/seed/`) to fill the providers table.
- Private keys exist only in a keys directory outside the repository (mode 600) and in each deployment platform
  app's env (`PROVIDER_PRIVATE_JWK` / `REGISTRY_SIGNING_JWK`, the JSON JWK on one line). Never
  commit a private key. Tests generate their own throwaway keys.
