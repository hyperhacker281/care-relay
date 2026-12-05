# CareRelay patient hub (CareRelay demo site)

One page where a fictional Alderbrook patient signs in with CareID and sees, in one place,
what the hospital, clinic, three pharmacies, lab and insurer hold about them and their
dependants. A care coordinator assistant (Open Agentic Web runtime, visitor's own LLM key)
reads those records through the page, books and sends after the patient confirms, and asks
registry-verified providers public questions. Everything is made up; nothing is medical advice.

Static site, no server. Origin `https://hub.care.example.invalid`, network
`carerelay_patient_hub`, one agent `care_coordinator`.

See the [independent network setup](../../README.md) for your own domains, API routing, and generated credentials. Origins in these notes are examples.

## Run it

From the repository root (Node 22 at `.tools/node/bin`):

```shell
node vendor/agentify-website/scripts/serve_site.mjs sites/hub --port 8080
```

The provider APIs allow CORS only from the hub's production origin, so private reads work
on `https://hub.care.example.invalid`, not on localhost. Demo sign-in: `CR-1001` / `deployment-supplied password`.
The demo starts clean (that one account, no data). The "Demo data" control on the sign-in card
calls `POST /<site>/api/demo/load` on all ten APIs at once and shows each result ("Load demo
data"); "Clear demo data" (after an in-page confirm) calls `demo/clear`. With the demo loaded,
`CR-1003` / `deployment-supplied password` (guardian of `CR-1004`) also signs in. With no home address in the
profile, `find_providers` measures distances from Alderbrook town centre (52.0430, -1.2880).

## CareID and privacy

- `js/careid-client.js` (copied from the registry) logs in at
  `POST https://api.care.example.invalid/registry/api/careid/login` and keeps the token in
  this tab's `sessionStorage` only.
- Only `js/care-api.js` puts the token in an `Authorization` header, on provider API calls
  and the registry's own patient endpoints (`/registry/api/me/...`).
  No action takes or returns it; every result passes `CareApi.safe()`, which hides any copy
  a provider might echo. Public slot searches and the registry lookup carry no token.
- Partner (agent-to-agent) requests carry only the assistant's generic question; the
  instructions forbid names, IDs, member numbers and record codes in them.

## Actions (`site-actions.js` → `Hub.page` in `js/hub-page.js` → `CareApi`)

| Action | Effect | Calls |
| --- | --- | --- |
| `get_my_care` | read | hospital `appointments`; clinic `me/visits`, `me/prescriptions`, `me/lab-orders`; each pharmacy `me/prescriptions`; lab `my/orders`, `my/reports`; insurer `me/coverage`, `me/claims` (also `?patient=` per dependant). Compact summary + site links; `ok:false` "Sign in first" when signed out |
| `send_prescription` | irreversible | `POST clinic/api/prescriptions/:code/send {pharmacy}` |
| `reserve_at_pharmacy` | irreversible | `POST <pharmacy>/api/reservations {rxCode, mode, lockerId?, zone?, slotId?, addressLine?}` (Linden/Oakfield collect only) |
| `request_pre_approval` | irreversible | `POST insurer/api/me/pre-approvals {serviceCode, provider, note?, patientId?}` |

Each irreversible action runs a synchronous check (`CareApi.check*`) that `site.js` also
uses for its dialog: the patient must be signed in, `get_my_care` read, codes the
patient's own. The provider's server has the final say.

**One booking path.** Every booking (clinic, hospital, lab, also a lab order from the
Today card) is `list_slots` then `book_slot`. `book_slot` takes a slotId from `list_slots`
or from a provider agent's v2 slot tools (clinic `2026-11-27-0830-dr-lindqvist`, hospital
`marsh-20261126-1000`, lab `CPS-2026-11-26-0715`), plus `ref` for a slot a partner holds,
and `tests`/`orderCode` for the lab. A refused booking lists that date again and returns
the nearest free times as `alternatives`.

### v2: registry profile (`js/profile-api.js`, views in `js/registry-views.js`)

Before CareID sign-in the page shows ONE card: what CareRelay is, the sign-in form, a 3-step
"How it works" and a small Demo fold-out (demo accounts, load/clear demo data). The tabs, views and
the assistant's container (`#agent-app`) stay hidden, so the assistant cannot be reached. After
sign-in there are five tabs, the only navigation (the header holds the brand, the signed-in name
and Sign out): **Home** (`#home`; `js/next-step.js` picks the ONE next step from the data: a
sharing request waiting, a visit ready for a claim, a bill waiting, a prescription to pick up, a
lab test to book, otherwise the four "Start something" tiles; plus the last five notifications),
**Ask** (`#assistant`; the chat and the Contacted timeline, three suggested questions that follow
the next step, "How the assistant works" folded), **Visits** (`#today`; `js/visits.js` groups the
care into visits, `js/visit-views.js` draws one card each with a Booked > Seen > Tests > Medicines
> Bill line, ONE button for the next step, details folded; a finished visit offers "Add to claim"
or says "Sent"), **My records** (`#profile`; profile, reports and prescriptions with medicine,
strength, form, dosage sentence and quantity, family, and Sharing and Messages folded in
`<details>`) and **Claims** (`#basket`; 1 Pick what to send, 2 Check what the insurer will see,
3 Send; only the patient sends, an insurer's request for a document is answered at the top of
Claims). Providers never send anything to the insurer. Old links `#reports`, `#sharing`,
`#messages` and `#notifications` open the tab that holds them now. The token lasts 8 hours and
renews itself; if it ever lapses the page stays as it is and shows "Sign in again to continue"
inline, with the chat untouched.

| Action | Effect | Calls |
| --- | --- | --- |
| `get_my_care` | read | hospital `appointments`; clinic `me/visits`, `me/prescriptions`, `me/lab-orders`; each pharmacy `me/prescriptions`; lab `my/orders`, `my/reports`; insurer `me/coverage`, `me/claims` (also `?patient=` per dependant). Compact summary + site links; `ok:false` "Sign in first" when signed out |
| `send_prescription` | irreversible | `POST clinic/api/prescriptions/:code/send {pharmacy}` |
| `reserve_at_pharmacy` | irreversible | `POST <pharmacy>/api/reservations {rxCode, mode, lockerId?, zone?, slotId?, addressLine?}` (Linden/Oakfield collect only) |
| `request_pre_approval` | irreversible | `POST insurer/api/me/pre-approvals {serviceCode, provider, note?, patientId?}` |

Each irreversible action runs a synchronous check (`CareApi.check*`) that `site.js` also
uses for its dialog: the patient must be signed in, `get_my_care` read, codes the
patient's own. The provider's server has the final say.

**One booking path.** Every booking (clinic, hospital, lab, also a lab order from the
Today card) is `list_slots` then `book_slot`. `book_slot` takes a slotId from `list_slots`
or from a provider agent's v2 slot tools (clinic `2026-11-27-0830-dr-lindqvist`, hospital
`marsh-20261126-1000`, lab `CPS-2026-11-26-0715`), plus `ref` for a slot a partner holds,
and `tests`/`orderCode` for the lab. A refused booking lists that date again and returns
the nearest free times as `alternatives`.

### v2: registry profile (`js/profile-api.js`, views in `js/registry-views.js`)

Before CareID sign-in the page shows only the sign-in card and a short explanation: the
tabs, views and the assistant's container (`#agent-app`) stay hidden, so the assistant
cannot be reached. After sign-in: **Profile** (details, items with status badges, add/edit,
evidence upload, record copies with issuer/version and file view, family), **Visits**
(`js/visits.js` groups the care into visits, `js/visit-views.js` draws them: Start something,
Current visit with a checklist and "Ready to send to insurer", Past visits, Direct services,
then Waiting on you and a folded timeline; the tab id is still `today`), **Reports** (record copies by kind), **Notifications**
(badge; polled every 30 s, new ones also appear as an assistant message in the chat),
**Claim basket** (tick items, choose documents, Send to insurer), **Messages**, **Ask** (one
assistant; the runtime's agents panel is hidden by `styles.css`; a **Contacted** timeline from
the sharing log sits next to the chat) and **Sharing** (share grants: approve with the ticked
items, decline, stop sharing; plus the sharing log).

| Action | Effect | Calls (registry, CareID) |
| --- | --- | --- |
| `get_profile` | read | `me/profile`, `me/records`, `me/grants` |
| `update_profile_item` | write | `POST me/profile/items` or `PATCH me/profile/items/:id` |
| `list_record_copies` | read | `me/records` |
| `list_notifications` | read | `me/notifications` |
| `respond_to_grant` | irreversible (dialog) | `POST me/grants/:code/approve|decline|revoke` |
| `get_basket` | read | `me/basket` |
| `set_basket_item` | write | `PATCH me/basket/:id {include?, documentIds?}` |
| `send_claim` | irreversible (dialog) | `POST me/basket/send {patientId?}` |

### Care v2: find care and share (`js/provider-finder.js`)

| Action | Effect | Calls |
| --- | --- | --- |
| `find_providers` | read | public `clinic/api/find?condition=` and `hospital/api/find?condition=` (same shape); sorted by distance (haversine) from the profile's `lat/lon` (or `near: "lat,lon"`). `list_slots`/`book_slot` take `provider: hospital` too (hospital `slots/earliest|day|check`, `POST appointments`, share card `PATCH appointments/:id`) |
| `list_slots` | read | public `clinic/api/slots/earliest`, `slots/day?date=` or `slots/check?date=&time=`; rendered as date/time chips in **Visits → Start a visit → Find a clinic or hospital** (a chip books through the same dialog) |
| `book_slot` | irreversible (dialog) | `POST clinic/api/appointments`; then the **share card** lists the profile items with the clinic's `needs` pre-ticked; **Share** → registry `POST me/grants` then clinic `PATCH appointments/:code {grantCode}` |

Lab v2: `find_providers {test}` asks the lab's public `tests?q=` ("where can I do this test",
with distance); `list_slots {provider: "lab", test}` reads `lab/api/slots/earliest|day|check`;
`book_slot` on a lab slot posts `lab/api/me/bookings {slotId, tests}` and the share card
PATCHes `lab/api/me/bookings/:code {grantCode}`. When the patient approves a pending grant
whose grantee is the lab and whose `appointmentRef` is a lab booking (`CPB-…`, a visit a
doctor booked), `respond_to_grant` (also Sharing in My records) PATCHes that booking with the grant
code, which confirms the visit. Lab report copies (with their file) show in My records like
every record copy.

## Partners and the verification gate

The front agent can call all ten CareRelay networks (registry, hospital, clinic, blood
centre, donor circle, three pharmacies, lab, insurer; see `allowed_peers`). The runtime
allows at most 4 partner calls per message and 1 per partner, so the instructions say to
ask at most the 3 pharmacies + 1 other.

`site.js` wraps `engine.onConsent`: before a card is shown it looks the partner's host up
in `GET https://api.care.example.invalid/registry/api/providers` (cached per page). Not
listed, not `verified`, or registry unreachable: the call is declined, no card is shown,
and the page says "Blocked: not verified by Alderbrook Care Registry". Verified: the card
gets "✓ Verified by Alderbrook Care Registry (licence …)" on top. "Always allow" is kept
by the hub, so the registry is still checked on every later call.

## Sharing log

Every private API call (organisation, what was read or sent, outcome, time) and every
partner contact (allowed, declined, blocked, with the request text) is listed in the
Sharing log section, kept in `sessionStorage`, with a Clear button.

## Tests and build

```shell
node vendor/agentify-website/scripts/build_network.mjs sites/hub/carerelay_patient_hub.hocon --manifest sites/hub/agent-manifest.json --check
node --test "sites/hub/tests/*.test.mjs"
```

Tests use a scripted model and a mocked `fetch` (no provider is called), and check among
other things that the token never appears in a prompt, tool argument, tool result, the log
or the page.

## Hosting

Vercel project `carerelay-hub`, static, `vercel.json` sets `Access-Control-Allow-Origin: *`
on `agent-manifest.json`, `carerelay_patient_hub.network.json`, `links.json`,
`agent-mcp.json`, `.well-known/nsdeploy*.json` and a locked CSP on
`runtime/sandbox-worker.js`. `.vercelignore` drops `tests/`.

Limits: static hosting with the skill's patched runtime; the network file and instructions
are public; partner calls run on the visitor's key and cost more than the card's estimate;
a partner that never answers leaves the chat waiting until reload.
