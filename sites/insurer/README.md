# Meridian Health Mutual (CareRelay demo site)

A fictional health insurer (a mutual) in Alderbrook. The page compares its three plans,
estimates what a service costs on each plan, lists the in-network providers, explains how
claims arrive, and has a staff claims desk where signed claims from providers appear live
with the result of the sender check. An assistant built with the Open Agentic Web runtime
runs in the visitor's browser on the visitor's own LLM key. Nothing here is medical or
financial advice.

See the [independent network setup](../../README.md) for your own domains, API routing, and generated credentials. Origins in these notes are examples.

## Run it

```shell
node vendor/agentify-website/scripts/serve_site.mjs sites/insurer --port 8080
```

Open http://127.0.0.1:8080/. Without the server, the page uses the demo data in
`js/plan-data.js` and says so. Demo staff code (shown on the page): `an operator-supplied code (browser fixtures are separate)`.

## Network and actions

Network URL: `<site origin>/meridian_health_mutual`, one agent, `insurer_assistant`.

| Action | Effect | Wraps |
| --- | --- | --- |
| `get_insurer_state` | read | `InsurerPage.getState`: plans (premium, deductible, out-of-pocket max), every service's rule per plan, out-of-network rule, network, facts, links. No member data |
| `estimate_coverage` | read | `InsurerPage.estimateCoverage` → `CoverageRules.estimate`: covered?, insurer pays, member pays, pre-approval needed. No personal data |

The bridge (`bridge/bridge-actions.js`) shares both reads with every origin (`"*"`).

### Linked site

The assistant can ask the Alderbrook Care Registry
(`https://registry.care.example.invalid/alderbrook_care_registry`) whether an organisation
is a verified provider. The consent card shows the registry's name and host and the first
140 characters of the request; **Always allow** skips the card for that host until the
page is reloaded. Requests carry only the organisation's name (the assistant is told never
to send personal details; the runtime does not filter, so the visitor checks the card).
The registry's network runs in this browser on the visitor's key, with only the reads its
bridge shares, and costs more than the card's token estimate.

## Data model (`js/`, shared by page, bridge and server)

- `plan-data.js`: plans Basic/Silver/Gold, service codes with list prices, coverage rule
  per plan and code (fixed fee or % after deductible, yearly limit, pre-approval
  `always` / `unless-emergency`, excluded), network, demo members (CR-1001..1004), seed
  claim history and one pending pre-approval (PA-26-0041, CR-1001 knee MRI).
- `coverage-rules.js`: estimate, claim normalisation and automatic adjudication
  (deductible, coinsurance, fixed fees, yearly limits, out-of-pocket cap, pre-approval
  holds, out-of-network 40%, emergencies; a hospital stay with an ER visit on the same
  claim is an emergency admission).
- `claim-desk.js`: receive a claim, request and decide pre-approvals (an approval
  re-decides the member's held lines); `InsurerLedger` is the in-memory insurer.

## Backend (`server/`)

| Endpoint | Access | Does |
| --- | --- | --- |
| `GET /insurer/api/health` | public | 200 when the database answers |
| `GET /insurer/api/state` | public | plans, rules, network, facts (+ raw `reference`) |
| `POST /insurer/api/coverage/estimate` `{plan, serviceCode, amount?, quantity?, inNetwork?, emergency?, deductibleMet?}` | public | estimate, read only |
| `POST /insurer/api/claims/inbox` | signed by the registry only (v2, 8 MB); a claim from a provider is refused 403 and logged | v2: `claim.submit` from the patient's claim basket, checked with the registry's key from its JWKS; documents stored in `claim_documents`; decided by the plan rules or held `needs documents` (e.g. `SPEC-VISIT` without a visit note/discharge document → a doc request goes to the patient as a registry thread). Answer `{ok, claimCode, status: approved/part_approved/rejected/needs_documents, items: [{basketItemId, status: paid/rejected/sent}]}`. Legacy provider claims: see below |
| `POST /insurer/api/threads/inbox` | signed by the registry (8 MB) | `doc.reply {ref: "DR-<id>", patientId, body, document?}`: answers the doc request, stores the file, decides the held claim when no request is open, notifies the patient |
| `POST /insurer/api/staff/claims/:code/doc-requests` `{askParty: "patient", text}` | staff | ask the patient for a document (registry thread). `askParty: provider` is refused (422): the patient may ask the provider themselves |
| `GET /insurer/api/staff/documents/:id` | staff | one claim document (base64); `staff/claims` lists each claim's `documents` and `docRequests` |
| `GET /insurer/api/me/coverage[?patient=CR-1004]` | CareID `records:read` | plan and usage this year |
| `GET /insurer/api/me/claims[?patient=]` | CareID `records:read` | claims and pre-approvals |
| `POST /insurer/api/me/pre-approvals` `{serviceCode, provider, note?, patientId?}` | CareID `claims:submit` | ask for pre-approval (201; 409 if one is open) |
| `GET /insurer/api/staff/claims` | `X-Staff-Code` | newest claims, pre-approvals, inbox attempts |
| `POST /insurer/api/staff/pre-approvals/:id/decide` `{decision: approved\|denied, note?}` | `X-Staff-Code` | decide; approval pays held lines |
| `POST /insurer/api/staff/reset-demo` | `X-Staff-Code` | re-seed members' usage, claims, pre-approvals (PA-26-0041 pending again) and the inbox log in one transaction |

CareID: ES256 against the registry JWKS (cached 10 min), `iss`, `aud`, `exp`, scope. A
guardian reads a dependant with `?patient=` (token `guardian_of`, or Meridian's own
register: CR-1003 → CR-1004).

**Claims inbox.** Body: the hospital's `carerelay.claim` format
(`{type, claimCode, provider, providerName, patientId, memberNumber, insurer, plan,
serviceDate, services: [{code, quantity, unitCents, amountCents, ...}], totalCents,
currency, reference, sentAt}`); extra fields (pharmacy `feeCents`, `medicineCents`,
`description`, lab `reference`) are ignored. Headers `X-CareRelay-Provider` and
`X-CareRelay-Signature` (compact JWS ES256 over the exact body; detached accepted). The
sender must be `verified` in `GET /registry/api/providers` (cached 10 min) with type
hospital, clinic, pharmacy or laboratory, else 401/403 (503 when the registry cannot be
read and nothing is cached). `claimCode` is the idempotency key: 201 new, 200 duplicate
(same content, e.g. an outbox retry), 409 same code with other content. Every attempt,
accepted or refused, goes to the inbox log the desk shows. Claims for an unknown member
are stored as denied.

Tables: `plans`, `services`, `coverage_rules`, `network_providers`, `members`,
`member_visit_counts`, `claims`, `claim_lines`, `pre_approvals`, `inbox_log`. Created and
seeded on start (the seed claims are decided by the same rules). Each claim and decision
runs in one transaction with the member's row locked.

Safety: 8 KB JSON bodies, strict fields on public/member/staff endpoints, rate limits
(120 requests, 20 writes, 120 inbox posts a minute per client), CORS for
`https://insurer.care.example.invalid` and `https://hub.care.example.invalid`, constant-time
staff code check, no error details in answers, JSON logs without patient data.

`docker-compose.yml`: `api` + `db` (`postgres:16-alpine`). Internal network
`insurer-internal`, subnet `172.31.10.0/24`; Postgres's own `pg_hba.conf` accepts TCP only
from it; the api reaches it as `insurer-db`, an alias that exists only there.

Env: `DB_PASSWORD` (required), `STAFF_CODE` (set it to `an operator-supplied code (browser fixtures are separate)`, the code
the page shows); optional `ALLOWED_ORIGINS`, `CARERELAY_API_HOST`,
`REGISTRY_PROVIDERS_URL`, `REGISTRY_JWKS_URL` (also the key that checks the registry's
claim.submit/doc.reply), `PROVIDER_PRIVATE_JWK` (insurer key, kid `provider-insurer-2026-11`, to
sign doc requests and notifications), `REGISTRY_API_URL`.

```shell
cd sites/insurer/server && npm ci && npm test   # API tests on an in-memory repository
```

## Build and test

```shell
node vendor/agentify-website/scripts/build_network.mjs sites/insurer/meridian_health_mutual.hocon --manifest sites/insurer/agent-manifest.json --check
node --test "sites/insurer/tests/*.test.mjs"
```

Never edit `runtime/`, `meridian_health_mutual.network.json`, `agent-mcp.json`,
`.well-known/` or the two generated files in `bridge/` by hand.

## Limits

- Static runtime; the network file is public; the LLM provider must allow CORS.
- Usage does not reset at a new plan year (the demo has one year, 2026).
- The staff desk is protected by one shared code, shown openly for the demo.
- The PG repository is not covered by automated tests (no Postgres here); the same
  decision functions are, through the in-memory repository.


