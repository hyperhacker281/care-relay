# UI simplification rules (binding for every site)

Owner's brief: "You have created a very complex UI. Simplify everything with the same logic: a step-by-step process for the doctor, the patient and everyone else. Clinic, hospital and the other organisations must not show their working features to the public: put them under a login, and leave only an information page that says the organisation exists and what it offers. Nobody can check pharmacy stock without a CareID. A doctor prescribes only by picking a medicine from the database and a fixed dose structure. You added the same sections in the header and in the body: fix that. Do it for all sites."

## 1. Every site has exactly three layers

1. **Public information (no login).** What the organisation is, what it offers (services, departments, plans, tests, opening hours, address on the map, contact), and "How to get care here" in 3 numbered steps that end with a button **Sign in with CareID at the patient hub** (link to https://hub.care.example.invalid). Nothing live or personal: NO slot finder, NO booking, NO stock or medicine availability, NO prices that depend on a person, NO cost calculator, NO eligibility check, NO blood stock wall, NO queue numbers. (Static facts such as "we stock chronic-care and over-the-counter medicines", opening hours, the plan comparison table of a mutual, test descriptions are fine because they are information, not availability.) Exception: the **registry** exists to be publicly checkable, so its register and "check a site" stay public.
2. **Staff sign-in.** A single clear "Staff sign in" tab using the sign-in that already exists on that site (doctor + PIN, staff code, desk code). Patients never sign in on a provider site: patients use the patient hub with CareID (the hub's assistant books, finds slots and medicines for them and asks these organisations' agents).
3. **Staff workspace (after sign-in).** A step-by-step workflow (section 3). Only a signed-in staff member sees live data and tools.

Demo codes stay visible on the staff sign-in card only (a small "Demo: staff code browser-fixture-only" / doctor PINs) because this is a hackathon demo.

## 2. No duplicate navigation

- The masthead/header holds ONLY: the brand, a link "Patient hub", and a "Staff sign in" button. NO anchor links to sections (the tab bar from `sections.js` is the only section navigation).
- No section appears twice (header + body, hero + tab, wayfinder strip + tabs, footer repeating nav). Remove duplicates.
- Hero: a short title, ONE sentence, and the two buttons. Keep decoration minimal.
- Tab labels are plain nouns, 4 to 5 tabs at most. Public tabs: `About`, `What we offer`, `Visit us` (hours, address, map, contact), `Get care` (3 steps). Then `Staff sign in`. After sign-in the tab bar switches to the workspace steps (public tabs collapse into one "Public page" tab).
- Long paragraphs go into a `<details class="more">`; each section has one heading, at most a short intro, then content.

## 3. Step-by-step staff workspaces

Show a numbered step bar (1 > 2 > 3 ...). Exactly one step is open at a time, with a single obvious primary button that moves to the next step; earlier steps stay visible as a one-line summary with an Edit link; later steps are greyed out until the current one is done. Use plain verbs. Per site:

- **Clinic doctor:** 1 Today's patients; 2 Open the patient (shows only what the patient chose to share); 3 Notes and diagnosis; 4 Prescribe (pick medicine from the formulary list, then strength and form, then dose pattern from the list, then days; the page shows the computed quantity and sentence; no free-text dose or quantity); 5 Order tests (optional); 6 Finish the visit (bills go to the patient's claim basket; show the line "Insurance is handled by the patient").
- **Hospital specialist:** same six steps, plus admit/discharge and blood requests in step 5 ("Needs from other organisations": blood, tests, beds). Prescribe uses the same formulary UI.
- **Lab staff:** 1 Today's bookings; 2 Collect sample; 3 Enter results; 4 Release (to the patient and ordering doctor).
- **Pharmacy staff:** 1 Incoming prescriptions and orders; 2 Check stock; 3 Dispense; 4 Done (bill goes to the patient's basket; never to the insurer). Stock editing is a separate "Shelf" tab in the workspace.
- **Insurer claims desk:** 1 Claims queue; 2 Review a claim; 3 Decide, or ask the PATIENT for a missing document (never the provider).
- **Blood centre staff:** 1 Requests; 2 Check stock; 3 Reserve or dispatch; stock update is a "Stock" tab in the workspace.
- **Donor circle staff:** 1 Open requests; 2 Match volunteers; 3 Invite.
- **Registry desk:** 1 Applications; 2 Check; 3 Approve or suspend.

## 4. Visual rules

- One column, max width about 720px for workflows; cards with generous spacing; one primary button per card; secondary actions as text links.
- Status as one short chip (word + colour), never a table of five columns on a phone.
- Use only each site's existing CSS variables; dark mode must work; no horizontal scroll at 390px.
- Keep every id and `data-ns-slot` that scripts and tests use (`#ns-input`, `#ns-key`, `#ns-apply`, `#ns-send`, `#agent-app`, `#assistant-status`, `#portal-*`, `#staff-*`, `#desk-*` and the like). When you restructure markup, keep those ids on the elements or update the test scripts in `the repository root/.tools/shots/` and unit tests accordingly.
- Progressive enhancement: if JS fails, the public information still reads.

## 5. The assistant on a provider site

- The "Ask" tab stays on every site (it is the point of the hackathon), laid out like the hub's.
- When nobody is signed in (public visitor) the assistant is in **public mode**: append one line to the front agent's instructions in memory (same mechanism as `AssistantMount.addToday(engine)` in `site.js`): "Public visitor, not signed in: answer only general information about this organisation (what it is, services, hours, address). For availability, slots, stock, prices, bookings or anyone's records say: patients sign in with CareID at the patient hub; staff sign in on the Staff tab. Never reveal stock levels, free times or personal data." After staff sign-in remove that line (or replace it with "Signed-in staff: you may use the tools").
- Partner (agent-to-agent) calls, bridges, `callerOrigins` and `.hocon`/`.network.json` are unchanged. Do not edit `runtime/`.

## 6. Language

Plain words, no jargon: "Sign in", "Next", "Done", "Needs your OK". Show what happens next in one line under each primary button.
