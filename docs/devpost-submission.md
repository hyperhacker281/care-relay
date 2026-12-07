# CareRelay: Devpost submission draft

Open Agentic Web Challenge. Deadline Mon 11 Jan 2027, 08:00 PST. Aim to submit by Fri 8 Jan.

## Fields to fill in

- **Project name:** CareRelay
- **Tagline:** Eleven independent healthcare organisations whose agents cooperate, only when the other side is verified and the patient agrees.
- **Public site URL (start here):** https://carerelay-hub.vercel.app
- **Agent network file:** https://carerelay-hub.vercel.app/agent-manifest.json (and the same path on each organisation's site)
- **Video:** YouTube link, under 2 minutes, your own voice (script below)
- **Otari account email:** the email of your Otari account (you fill this in)
- **Otari pain point:** see the suggestions at the bottom, and replace them with what actually annoyed you

## Text description (paste)

CareRelay is a healthcare network of 11 independent organisations in a fictional town, Alderbrook: a patient hub, a care registry, a hospital, a family clinic, three pharmacies, a diagnostic lab, an insurer, a blood centre and a donor circle. Each one is its own open agentic website with its own agent network, its own API and its own Postgres database. None of them can see another's data.

What the agents do together
- A patient signs in with CareID (issued by the registry) and talks to one assistant. It finds a clinic or hospital for a condition by distance, asks that organisation's own agent for doctors and free times (including dates in plain words like "next Friday at 10"), and books through a confirmation step.
- Doctors, lab staff and the insurer's claims desk each have their own assistant. A hospital doctor can ask the blood centre's agent to reserve units and the donor circle's agent to post an urgent appeal; a clinic doctor can ask the lab's agent to hold a test slot; a pharmacy asks the other pharmacies who has a medicine in stock.
- The medicine finder asks all three pharmacy agents and returns the nearest shop with everything, the nearest combination of shops, or a farther shop that has it all.

How trust works (this is the point of the project)
- Verified organisation: before any agent calls another, the page asks the Care Registry whether the other organisation is verified, and refuses unverified or suspended ones. Actions that change something (holding a slot, reserving blood, posting a donor request) are shared only with the specific partner organisations that really work together, and the receiving site checks the registry again.
- Verified person: private actions need the patient's CareID token. The token lives only in the hub page's own code and never reaches a model, a tool argument or a partner. Partners only ever see an anonymous REF code.
- Consent: after booking, the patient chooses which profile items the doctor may see. Providers read shared data only through a signed request that the registry answers only while the grant is approved.
- Nothing reaches the insurer by itself: every bill goes to the patient's claim basket and the patient chooses what to send. If a document is missing, the insurer asks the patient through a thread; the patient can ask their clinic or lab for the document and decides what to send.
- Servers talk to each other with signed (ES256) messages that the receiver verifies against the registry.

Built with the open agentic web spec: agent-manifest.json and a network file per site, the unmodified browser runtime, partner tools between networks, website actions with confirmation dialogs, and a bridge that shares public reads and verified-only writes between organisations. Visitors bring their own AI key (we tested with Otari). Hosting: websites on Vercel, each organisation's API and database on its own container behind one tunnel.

What we built during the hackathon: everything. Also shared with the community: the repository includes the signed-message and CareID verification kit, a live end-to-end test of the whole patient journey, and a browser test that drives every assistant with a real model.

## Testing instructions (paste)

1. Open https://carerelay-hub.vercel.app. The page starts empty on purpose.
2. Press "Load demo data" (fills all 10 organisation servers with an example story). Press "Clear demo data" at any time to empty it again.
3. Sign in with CareID: patient ID `CR-1001`, password `demo-morgan`.
4. Open the "Ask" tab, add your own AI key in "AI model settings" (an Otari key works; the key stays in your browser), then try:
   - "I have asthma, find me a clinic near me."
   - "Book me a GP visit next Friday at 10am." (confirm in the dialog; it then asks what to share with the doctor)
   - "Where can I get the medicines from my prescription?"
   - "What is in my claim basket?" then "Send everything to my insurer."
5. Organisation sites (each has its own assistant): clinic https://carerelay-clinic.vercel.app, hospital https://carerelay-hospital.vercel.app, lab https://carerelay-lab.vercel.app, insurer https://carerelay-insurer.vercel.app, blood centre https://carerelay-bloodbank.vercel.app, donor circle https://carerelay-donors.vercel.app, pharmacies https://carerelay-pharmacy-linden.vercel.app, https://carerelay-pharmacy-harbour.vercel.app, https://carerelay-pharmacy-oakfield.vercel.app, registry https://carerelay-registry.vercel.app.
6. Staff side: staff code `alderbrook-staff-demo`. Clinic doctor PINs 2401 to 2407; hospital specialist PINs 2501 to 2512. Sign in as a doctor, open an appointment, then ask the doctor's assistant to reserve blood or ask another organisation.
7. The demo is shared: pressing Clear empties it for everyone.

## Video script (about 110 seconds; record it yourself in your own voice)

Screen: the hub in a browser. Say it in your own words; this is the order and the one idea per step.

1. (0:00) Problem: "Healthcare data sits in separate systems that cannot talk safely. CareRelay is eleven organisations, each with its own site, database and agent, that cooperate only when the other side is verified." Show the map or the hub sign-in.
2. (0:15) Sign in as the patient, press Load demo data. "Only the registry-issued CareID unlocks private data; the token never reaches the AI."
3. (0:30) Ask: "I have asthma, find me a clinic." Show the clinic found by distance and its agent's answer in the Contacted panel.
4. (0:45) Ask: "Book me a GP visit next Friday at 10am." Confirm the dialog, then show the share card: "I choose what the doctor sees."
5. (1:05) Switch to the hospital site, sign in as a specialist, open the patient case, ask the assistant to reserve B negative blood and post an urgent appeal. Show the consent card, then the reservation and the live donor appeal. "The hospital's agent talked to the blood centre's agent and the donor circle's agent, and each checked the registry first."
6. (1:35) Back in the hub: the claim basket. "Nothing goes to the insurer until the patient sends it."
7. (1:45) Close: "Open agentic websites that cooperate, with verification and consent built in. CareRelay."

Before recording: press Clear then Load demo data, start a New chat, use a fresh browser window. Do not show your API key.

## Otari pain points (pick or replace; these are things we hit)

- The runtime's key presets force the model `alibaba/qwen3.8-flash` whenever an Otari key is pasted, overriding the model chosen in the network file; changing it needs the "Model" advanced field every time.
- Several models in the catalogue return "No credential is configured for provider" (openai, anthropic, deepseek via some routes), so a model that appears in the list may not work for a given key. There is no way to filter the list to models your key can actually use.
- Intermittent HTTP 502 "All upstream providers failed" on `alibaba/qwen3.8-flash`, roughly 1 in 20 requests in our tests, with no retry or fallback model.
- Unsupported JSON-schema keywords (for example `pattern`) in a site's action definitions crash the whole partner bridge with a generic "Action bridge unavailable" message, which took a long time to trace; a clearer error naming the keyword would have saved hours.

## Optional extras

- Ask before adding the sites to the spec repo's public list of agentic websites (agentic_websites.md).
- Rerun a full clear and load before recording and again just before submitting.
- The servers must stay running until 18 Jan 2027 (end of judging).
