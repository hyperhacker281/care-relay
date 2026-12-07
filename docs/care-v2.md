# CareRelay v2: patient journey, ownership rules and database schema

Binding for every site, together with `network-contract.md` (v2 wins where they differ).
Every organisation still has its own server and its own Postgres. Nothing is shared except
signed messages over HTTPS.

## 1. Ownership rules (the whole design follows from these)

1. **The issuer owns the original.** A visit note, diagnosis, lab report, prescription, invoice
   or bill lives on the server of the organisation that wrote it. Only that organisation's staff
   can change it. A change creates a new version and is pushed again automatically.
2. **The registry holds the patient's profile.** It stores
   (a) what the patient says about themself (address, allergies, conditions, medicines,
   emergency contact), each item `self_reported` until registry staff verify it from an
   uploaded document, and
   (b) a **copy** of every record an issuer pushes (summary + file), read-only for the patient,
   marked with issuer and version.
3. **Nothing about a patient leaves without consent.** A provider gets patient data only through
   a **share grant** the patient approved in the hub (which items, for which appointment, until
   when). The patient can change the list before approving or revoke it later.
   A doctor booking on the patient's behalf creates a *pending* grant: the patient gets a
   notification and decides.
4. **Nothing goes to the insurer by itself.** Every billable item lands in the patient's
   **claim basket** at the registry. The patient picks items and documents and presses Send.
   The insurer asks the **patient** for a missing document (a registry thread); the patient may ask
   their clinic, hospital or lab for it through a thread, and decides what to send. No provider (clinic,
   hospital, lab, pharmacy, blood bank, donors) ever sends a claim, bill or document to the insurer, and
   the insurer refuses one if it arrives (403, logged).
5. **One agent.** The hub shows one assistant. It only appears after CareID sign-in. Contacts with
   other organisations show in a "Contacted" timeline (who, what was asked, what came back), not
   as a list of agents.

## 2. Patient journey (what the hub agent does)

1. Sign in with CareID (registry) → hub shows profile, notifications, claim basket, then the
   assistant (BYOK key) is enabled.
2. "I have <symptom/condition>, find a clinic" → agent asks clinics/hospital (partner calls) for
   specialities that treat it, sorts by distance from the patient's address, or shows what
   the patient named. Hospital is suggested for serious illness/injury.
3. Patient picks → agent fetches doctors (speciality, languages) and the earliest slots.
   Slots render as **date/time chips**; "other date" picker; or the patient gives a date/time
   first and the agent checks that.
4. Agent asks "Book it?" → booking. Then the **share card**: list of profile items the doctor
   may need (pre-ticked by the clinic's `needs` list), patient ticks/unticks → grant.
5. After the visit the doctor writes notes/diagnosis → pushed to the profile copy + a
   notification in chat.
6. Doctor orders a test: either (a) doctor books a lab slot → pending grant + notification, or
   (b) "patient arranges" → order goes into the profile; agent can find a lab and book.
7. Lab report (PDF/image) → stored at the lab, copied to the profile, chat notification.
8. Prescription → profile + notification; doctor may suggest a pharmacy. Agent "where can I get
   these?" → asks pharmacies for every item, returns: nearest with all items; nearest
   partial combinations (shop A has 2, shop B has 1); farther shop with everything.
9. Every invoice/bill → claim basket (a copy; the provider never sends it on). Patient edits what to send → insurer. Insurer asks the patient for
   documents → thread in the hub.
10. Doctors (clinic/hospital) request blood for a patient (normal or emergency) → blood centre,
    and if short → Donor Circle (existing flow).
11. Hospital: referrals in from clinics, beds/amenities booking, its own lab and pharmacy
    (same tables as below, on the hospital's own DB).

## 3. Messages between servers (all signed as in the contract §3b)

| Message | From → To | Endpoint |
| --- | --- | --- |
| `record.push` (new/updated record + optional file) | clinic/hospital/lab/pharmacy → registry | `POST /registry/api/records/inbox` |
| `notify` (text, link, kind) | any provider/insurer → registry | `POST /registry/api/notifications/inbox` |
| `basket.add` (billable item + document refs) | provider → registry | `POST /registry/api/basket/inbox` |
| `grant.request` (doctor booked for patient) | provider → registry | `POST /registry/api/grants/request` |
| `grant.fetch` (read what the patient shared) | provider → registry | `GET /registry/api/grants/:code/data` (signed request) |
| `claim.submit` (patient-chosen items + files) | registry → insurer | `POST /insurer/api/claims/inbox` |
| `doc.request` / `doc.reply` (insurer) | insurer → registry (the patient); the patient's reply goes back registry → insurer | `POST /registry/api/threads/inbox`, `POST /insurer/api/threads/inbox` (registry-signed only) |
| `doc.request` / `doc.reply` (patient asks a provider) | patient → registry → clinic/hospital/lab; the provider answers the registry, into the patient's thread | `POST /registry/api/me/threads`, `POST /<site>/api/threads/inbox` (registry-signed only), `POST /registry/api/threads/inbox` |
| lab order, referral, rx | provider → provider | existing inbox endpoints + `referrals/inbox` |

Files: max 5 MB, types PDF/PNG/JPEG only, stored as `bytea` with `sha256`; sent base64 in
the signed JSON body (body limit for these endpoints 8 MB). Hub uploads go to the registry with
the CareID token.

## 4. Schemas (each in that site's own Postgres)

Common columns omitted below: `created_at timestamptz default now()`, `updated_at`.
`patient_id text` is the CareID (`CR-1001`). Codes are short human codes (`APT-7K2Q`).

### registry
```
patients(id pk, name, dob, blood_group, password_hash, guardian_of text[],
         address_line, city, lat numeric, lon numeric, phone, email,
         insurer_key, member_no, emergency_name, emergency_phone)
profile_items(id pk, patient_id fk, kind check in ('allergy','condition','medicine','vaccination','note'),
         label, detail, status check in ('self_reported','pending_review','verified','rejected'),
         evidence_doc_id fk null, reviewed_by, reviewed_at)
documents(id pk, patient_id fk, owner check in ('patient','issuer'), issuer_key null,
          title, mime, size_bytes, sha256, data bytea)
record_copies(id pk, patient_id fk, issuer_key, issuer_ref, version int, kind check in
          ('visit_note','diagnosis','lab_order','lab_report','prescription','referral','invoice','discharge'),
          title, summary jsonb, document_id fk null, superseded bool, unique(issuer_key, issuer_ref, version))
share_grants(code pk, patient_id fk, grantee_key, purpose, appointment_ref, item_ids int[],
          record_ids int[], status check in ('pending','approved','declined','revoked','expired'),
          requested_by check in ('patient','provider'), expires_at)
notifications(id pk, patient_id fk, from_key, kind, title, body, link_ref, read_at null)
basket_items(id pk, patient_id fk, provider_key, service_code, description, amount_cents,
          service_date, document_ids int[], include bool default true,
          status check in ('draft','sent','paid','rejected'), claim_ref null)
threads(id pk, patient_id fk, party_key, subject, status) ; thread_messages(id pk, thread_id fk,
          author check in ('patient','party'), body, document_id null)
providers(...existing), changelog(...existing), login_audit(...existing)
```

### clinic (and the hospital uses the same shape for its departments)
```
clinic_info(name, address, city, lat, lon, phone, opening_hours jsonb)
specialities(code pk, name, conditions text[])          -- "treats": search by condition
doctors(id pk, name, speciality_code fk, languages text[], bio, staff_pin_hash)
slots(id pk, doctor_id fk, starts_at, minutes, status check in ('open','held','booked','blocked'))
appointments(code pk, slot_id fk unique, patient_id, reason, status check in
          ('booked','checked_in','done','cancelled','no_show'), grant_code null, booked_by
          check in ('patient','doctor'))
needs(speciality_code fk, item_kind)                    -- what the doctor usually wants shared
visit_notes(id pk, appointment_code fk, doctor_id, summary, diagnosis, version int, pushed_at)
lab_orders(code pk, appointment_code fk, patient_id, tests text[], note, mode check in
          ('doctor_booked','patient_arranges'), lab_key null, lab_booking_ref null, status)
prescriptions(code pk, appointment_code fk, patient_id, valid_until, suggested_pharmacy null,
          version int, status) ; prescription_items(id pk, rx_code fk, medicine, strength, qty, dosage)
referrals(code pk, from_appointment fk, patient_id, to_key, speciality, urgency, note, status)
invoices(code pk, appointment_code fk, patient_id, lines jsonb, total_cents, pdf bytea, version int)
blood_requests(code pk, patient_id, doctor_id, group, component, units, urgency, status)
outbound_messages(id pk, kind, to_key, body jsonb, status, attempts, last_error)   -- outbox
```

### hospital — everything in clinic, plus
```
departments(code pk, name, kind check in ('clinical','diagnostic','pharmacy','emergency'))
wards(code pk, name, kind, beds_total) ; beds(id pk, ward_code fk, label, status check in
          ('free','reserved','occupied','cleaning'))
amenities(code pk, name, kind, price_cents, bookable bool)
bed_bookings(code pk, patient_id, ward_code, from_date, to_date, reason, status, grant_code null)
amenity_bookings(code pk, patient_id, amenity_code, starts_at, status)
admissions(code pk, patient_id, bed_id, admitted_at, discharged_at, discharge_note)
er_status(...existing)
```

### lab
```
lab_info(name, address, lat, lon, opening_hours) ; tests(code pk, name, price_cents, prep, turnaround_hours)
slots(id pk, starts_at, minutes, status) ; bookings(code pk, slot_id unique, patient_id, order_code null,
          tests text[], booked_by, grant_code null, status)
orders_in(code pk, from_key, patient_id, tests text[], note, status)
reports(code pk, booking_code fk, patient_id, results jsonb, file bytea, mime, version int, released_at)
invoices(...as clinic)
```

### pharmacy (each of the three, own DB)
```
pharmacy_info(name, address, lat, lon, opening_hours, delivery bool)
products(sku pk, name, generic, strength, form, price_cents, rx_only bool)
stock(sku fk pk, qty, restock_date null)
prescriptions_in(code pk, patient_id, from_key, items jsonb, status check in
          ('received','ready','dispensed','refused'))
orders(code pk, patient_id, rx_code null, items jsonb, mode check in ('collect','delivery'), status)
invoices(...as clinic)
```
Public tool `check_list(items[])` → per item: in stock, qty band, price, alternative.
The hub (not a pharmacy) combines the answers with distance.

### insurer
```
plans(...existing) ; members(member_no pk, patient_id, plan_code, valid_from, valid_to)
claims(code pk, member_no, patient_id, submitted_by check in ('patient'), items jsonb,
       total_cents, status check in ('received','needs_documents','approved','part_approved','rejected','paid'),
       decision_note)
claim_documents(id pk, claim_code fk, title, mime, sha256, data bytea)
doc_requests(id pk, claim_code fk, ask_party check in ('patient','provider'), party_key, text,
       status check in ('open','answered','closed'))
```

### blood centre / donors — unchanged, plus requests from the clinic (same message as the hospital).

## 5. Hub (browser only, no DB)

- Before sign-in: only the sign-in card and a short explanation. No chat, no partner list.
- After sign-in: tabs **Profile** (items + verify upload + record copies), **Appointments**,
  **Reports & prescriptions**, **Notifications**, **Claim basket**, **Messages**, then the
  assistant. The runtime's "Agents working for you" panel is hidden by CSS; a
  **Contacted** timeline (from the sharing log) shows each organisation asked and the answer.
- Chat shows new notifications as assistant messages ("Clearpath released your CBC report").
- Site actions (website_*): get_profile, update_profile_item, upload_document,
  find_providers(condition, near), list_slots(provider, doctor?, date?), book_slot,
  create_share_grant(items), respond_to_grant, list_notifications, find_medicines(rx_code|items),
  get_basket, set_basket_item, send_claim, reply_thread.

## 6. Build order (one builder at a time)

1. Registry v2 (profile, documents, verification queue for staff, grants, notifications, basket,
   threads) + hub v2 (login gate, tabs, single assistant, Contacted timeline).
2. Clinic v2 (search by condition, slots/date picker, booking + grant, doctor portal: notes,
   lab order modes, rx, referral, invoice, blood request; pushes).
3. Lab v2 (bookings, report upload PDF/image, push + notify + basket).
4. Pharmacies v2 (check_list, orders; hub medicine finder with distance combos).
5. Hospital v2 (clinic features + beds, amenities, admissions, referrals in).
6. Insurer v2 (claims from basket only, document requests, threads).
