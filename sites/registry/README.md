# Alderbrook Care Registry (CareRelay demo site)

The fictional trust registry of Alderbrook's care providers. It lists every verified
provider with its licence, website, agent network URL and public signing key, lets anyone
check whether a site is a verified provider, and runs **CareID**, the patient sign-in the
providers trust. An assistant built with the Open Agentic Web runtime runs in the
visitor's browser on the visitor's own LLM key. Everything here is made up and nothing is
medical advice.

This site is fully independent: everything it needs is in this folder, and it is deployed
as its own Vercel project (`carerelay-registry`) plus its own API and Postgres.

## Pages

| File | Page |
| --- | --- |
| `index.html` | Register of certificates (licence, origin, network, key id, in-browser SHA-256 key fingerprint), register statistics, "Check a site", "Verify a signed message" (ES256 JWS checked in the browser), ledger of registry decisions, the registry's facts, the assistant |
| `server` staff route | `POST /registry/api/staff/reset-demo` with header `X-Staff-Code` = env `STAFF_CODE` re-seeds providers, patients and changelog and empties login_audit in one transaction (401 wrong code, 503 when unset). |
| `careid.html` | What CareID is, the scopes, the four demo accounts (shown openly), a sign-in test that shows the token's decoded header and claims, checks its signature in the browser against `/.well-known/jwks.json` and can introspect it. The token is kept nowhere |
| `how.html` | How verification works: listed origins, provider keys and signed messages, CareID scopes, the API |
| `.well-known/jwks.json` | The CareID public key (copy of `docs/public-keys.json` → `registry`) |
| `lib/careid-client.js` | Reusable CareID browser module (see below) |

See the [independent network setup](../../README.md) for your own domains, API routing, and generated credentials. Origins in these notes are examples.

## Run it

From the repository root (Node 22, see the root README):

```shell
node vendor/agentify-website/scripts/serve_site.mjs sites/registry --port 8080
```

Open http://127.0.0.1:8080/. Locally there is no `/registry/api`, so the directory shows
the published snapshot with a note, and the CareID sign-in test says the registry cannot be
reached. To try the assistant, open **⚙ AI model settings** under **Ask the Alderbrook Care
Registry** and paste a key. Afterwards delete the saved setup and close the tab. The
assistant sends your messages, and the page data it reads, to the LLM provider you pick.

## Network and actions

Network URL: `https://registry.care.example.invalid/alderbrook_care_registry`, one agent,
`registry_assistant`. It calls no partner sites.

| Action | Effect | Wraps |
| --- | --- | --- |
| `get_registry_state` | read | `RegistryPage.getState`: facts, pages, every listing (no key material), counts, CareID scopes, changelog, the page's filter and latest check |
| `find_providers` | read | `RegistryPage.findProviders`: by type, part of the name, status. Changes nothing, not even the page's filter |
| `verify_origin` | read | `RegistryPage.verifyOrigin`: origin, URL or host → verified true/false and the listing. Same rules as the "Check a site" form |

There are no CareID actions: passwords and tokens never reach an agent. Other agent sites
can run this network; its bridge (`bridge/bridge-actions.js`) shares all three reads with
every origin (`"*"`), so any site's assistant can ask "is this origin verified?". Callers'
agents get no site tools of the page itself; the assistant points to this site's pages.

## Data

`js/registry-store.js`: `LiveRegistryStore` reads `/registry/api/providers` and
`/registry/api/changelog` (same origin, Vercel forwards to the server). When it cannot be
reached, `RegistryStore` gives the published snapshot from `js/registry-data.js`, and the
page says "Live registry unavailable, showing the registry's published snapshot (demo
data)". The rules (origin normalising, verification, search) are in
`js/registry-rules.js`, shared by the page, the bridge and the server.

## Backend (`server/`)

| Endpoint | Access | Does |
| --- | --- | --- |
| `GET /registry/api/health` | public | `{"ok":true,"service":"alderbrook-care-registry-api"}`, 503 when the DB does not answer |
| `GET /registry/api/providers` | public (CORS `*`) | JSON **list** of `{key, name, type, origin, networkUrl, apiBase, licenceId, status, kid, publicJwk, verifiedSince}` |
| `GET /registry/api/providers/verify?origin=…` (or `?key=<site key>`) | public (CORS `*`) | `{verified, provider, origin, answer, note?}`; 422 for unreadable input |
| `GET /registry/api/jwks` | public (CORS `*`) | `{"keys":[CareID public JWK]}`, derived from the signing key |
| `GET /registry/api/changelog` | public (CORS `*`) | the registry's decisions, oldest first |
| `POST /registry/api/careid/login` | CORS allow-list | `{patientId, password, scope?}` → `{ok, token, tokenType, expiresAt, patient:{id,name}, scope}`; 401 with one generic message for any wrong ID or password |
| `POST /registry/api/careid/introspect` | CORS allow-list | `{token}` → `{active, sub, scope, exp, guardian_of?}` or `{active:false}` (debugging) |

- CareID token: compact JWS ES256, header `kid` `careid-registry-2026-11`; claims `iss`
  `https://registry.care.example.invalid`, `sub`, `name`, `scope` (all five by default, or
  the subset asked for), `aud` `carerelay`, `iat`, `exp` (+15 min), `jti`, and
  `guardian_of` (e.g. `["CR-1004"]` for CR-1003).
- Tables (own Postgres): `providers` (with `public_jwk`, `status` verified/suspended),
  `patients` (scrypt hash, `guardian_of`), `login_audit` (patient ID tried if well-formed,
  time, ok, HMAC of the client address; 30 days kept), `changelog`. Seeded once on start
  from `server/seed/public-keys.json` (copy of `docs/public-keys.json`),
  `server/seed/patients.json` and `js/registry-data.js`; later decisions are kept.
- Safety: 8 KB JSON bodies, unknown fields refused, rate limits (120 requests/min per
  client; login 5/min per client, 10 per 15 min per patient ID, 60/min overall;
  introspect 30/min), CareID POSTs from a browser only from
  `https://registry.care.example.invalid` and `https://hub.care.example.invalid`
  (server-to-server calls carry no Origin and are allowed), no error details, JSON logs.
- Env: `DB_PASSWORD`, `REGISTRY_SIGNING_JWK` (CareID private JWK, JSON on one line; the
  server refuses to start if it does not match the published key), optional `AUDIT_SALT`,
  `ALLOWED_ORIGINS`.
- `docker-compose.yml`: `api` and `db` (`postgres:16-alpine`). The internal network has
  the fixed subnet `172.31.1.0/24`, and Postgres uses its own `pg_hba.conf` that accepts
  TCP logins only from that subnet.

### v2: patient profile, consent, notifications, claim basket (`docs/care-v2.md`)

`src/care-service.js` (rules), `src/care-tables.js` (schema, idempotent `ALTER TABLE ... ADD
COLUMN IF NOT EXISTS` / `CREATE TABLE IF NOT EXISTS`, safe on the live DB), `src/care-seed.js`
(demo seed, also restored by `reset-demo`), `src/jws.js` (signed provider messages).

| Endpoint | Access | Does |
| --- | --- | --- |
| `GET/PATCH me/profile` | CareID | profile fields, items, document list; PATCH contact fields and insurance membership (`insurerKey` = a verified insurer, `memberNo`; both `null` to remove) |
| `POST me/profile/items`, `PATCH/DELETE me/profile/items/:id` | CareID | self-reported items (an edit makes it self-reported again) |
| `POST me/documents` | CareID, 8 MB body, 10/min | `{title, mime, dataBase64, itemId?}`; PDF/PNG/JPEG (magic bytes checked), at most 5 MB, sha256; with `itemId` the item becomes `pending_review` |
| `POST me/profile/items/:id/evidence` | CareID | `{documentId}` → `pending_review` |
| `GET me/documents/:id` | CareID | own (or dependant's) document with `dataBase64` |
| `GET me/records?kind=` | CareID | record copies: issuer, version, `superseded` |
| `GET/POST me/grants`, `PATCH me/grants/:code`, `POST me/grants/:code/approve|decline|revoke` | CareID `consent:share` | share grants; approve may narrow `itemIds`/`recordIds` |
| `GET me/notifications?unread=1`, `POST me/notifications/read` | CareID | patient + dependants, newest first |
| `GET me/basket`, `PATCH me/basket/:id`, `POST me/basket/send` | CareID (`claims:submit` to send) | claim basket; send signs `claim.submit` (registry key, `X-CareRelay-Provider: registry`) to the insurer's `claims/inbox`; if the insurer refuses (502 `{kept:true}`) items stay `draft`; its answer's `items: [{basketItemId, status: sent/paid/rejected, note?}]` set each item's status |
| `GET me/threads`, `POST me/threads/:id/reply` | CareID | message threads; a reply on a thread opened by `threads/inbox` is forwarded, signed by the registry, as `doc.reply {ref, patientId, body, document?}` to the party's `threads/inbox` (`forwarded: true/false`) |
| `GET staff/verification-queue`, `GET staff/documents/:id`, `POST staff/verification/:id/approve|reject` | `X-Staff-Code`, 60/min | the Verification desk (reject needs a note); the patient gets a notification |
| `POST records/inbox` | signed (hospital, clinic, lab, pharmacy), 8 MB | `record.push {patientId, issuerRef, version, kind, title, summary, document?, notify?}`; a newer version marks older ones `superseded`; the same version again is a no-op; an older one is refused (409) |
| `POST notifications/inbox` | signed (any verified provider or insurer) | `notify {patientId, kind, title, body?, linkRef?}` |
| `POST me/threads` `{patientId?, providerKey, subject, body}` | CareID `records:read` | the patient asks a clinic, hospital, lab or pharmacy for a document: a signed `doc.request` (ref `PT-<thread id>`) to its `threads/inbox`; the provider's `doc.reply` lands in the thread and the file in the patient's documents. Nothing goes to the insurer |
| `POST threads/inbox` | signed (any verified provider or insurer) | `doc.reply {patientId, ref: "PT-…", body, document?}` from a provider (the patient's thread); or `doc.request {patientId, ref, subject, body, linkRef?}` → a thread with the patient (one per sender `ref`) + notification |
| `POST basket/inbox` | signed (care providers) | `basket.add {patientId, providerRef, serviceCode, description, amountCents, serviceDate, recordRefs?}`; idempotent per `providerRef` |
| `POST grants/request` | signed (care providers) | `grant.request {patientId, purpose, appointmentRef?, itemKinds?, days?}` → pending grant (items of those kinds pre-ticked) + notification |
| `GET grants/:code/data` | signed GET | the sender signs `{"method":"GET","path":"<path>","iat":<unix s>}` (5 min); 200 with only the granted items/records when approved and not expired, else 403 |

Patient endpoints serve only the caller's own data or a dependant's (`guardian_of` in the
DB); browsers only from the allow-list (never `*`). Signed messages are checked like every
provider checks them: sender `verified` in this registry, allowed type, ES256 by its
registered key (kid must match) over the exact body. No new env vars.

```shell
cd sites/registry/server && npm ci && npm test   # API tests, in-memory repository, throwaway key
```

The website's **Verification desk** (`#desk`, `js/verification-desk.js`) opens the queue
with the staff code (kept in page memory only), shows each item with its evidence
document and verifies or rejects it.

## `lib/careid-client.js` (copy, do not import)

A dependency-free ES module other CareRelay sites may copy into their own folder:

```js
import { CareIdClient } from "./careid-client.js";
const careId = new CareIdClient();                  // apiBase defaults to the public registry API
const result = await careId.login("CR-1001", "deployment-supplied password");   // {ok, patient, scope, expiresAt} or {ok:false, reason}
const token = careId.getToken();                    // null when signed out or expired
await fetch(providerUrl, {headers: careId.authHeader()});      // Authorization: Bearer <token>
careId.logout();
```

- The token is kept in this tab's `sessionStorage` (`carerelay.careid`) and dropped at
  expiry. Pass `{storage: null}` to keep it in memory only, or `requestToken()` to get a
  token without keeping it. `CareIdClient.decode(token)` reads claims for display only;
  providers verify signatures on their server.
- Browser calls to the registry API are allowed only from the registry and the hub.
- Never put the token in an LLM prompt, tool argument, tool result or partner request.

## Demo accounts

By default only `CR-1001`/`deployment-supplied password` exists (name and date of birth, nothing else).
`POST /registry/api/demo/load` adds the full demo: `CR-1002`/`deployment-supplied password`, `CR-1003`/`deployment-supplied password`
(guardian of CR-1004), `CR-1004`/`deployment-supplied password` and everyone's profile data; `demo/clear` and
`staff/reset-demo` go back to the one empty account.

## Build and test

```shell
node vendor/agentify-website/scripts/build_network.mjs sites/registry/alderbrook_care_registry.hocon --manifest sites/registry/agent-manifest.json --check
node --test "sites/registry/tests/*.test.mjs"
```

Never edit `runtime/`, `alderbrook_care_registry.network.json`, `agent-mcp.json`,
`.well-known/nsdeploy*.json` or the two generated files in `bridge/` by hand.

## Hosting

`vercel.json` rewrites `/registry/api/*` to `https://api.care.example.invalid/registry/api/*`,
sends `Access-Control-Allow-Origin: *` on the public agent files and `/.well-known/jwks.json`,
and the CSP on `runtime/sandbox-worker.js`. Nothing blocks framing of `bridge/`.

## Limits

- Static runtime: reads run without a dialog (there are no writes here).
- The LLM provider must allow browser (CORS) calls. The network file is public.
- Without the server, the directory shows the snapshot and CareID sign-in is unavailable.
- Listing changes (suspensions, key rotation) are done in the database by the registry
  operator; there is no admin API.
