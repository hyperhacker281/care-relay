import { createHash } from "node:crypto";

/**
 * The registry v2 demo seed (docs/care-v2.md): the demo patients' profile fields
 * (Alderbrook addresses with coordinates, insurer membership, emergency contact), a few
 * profile items (some verified, one waiting for review), one record copy each with its
 * file, two notifications, two claim-basket items and one insurer thread for CR-1001.
 * Everything is fictional. Written through the repositories' generic table methods, so
 * the in-memory and Postgres repositories seed the same rows.
 */
export class CareSeed {
  /** Profile fields of the four demo patients. */
  static PROFILES = {
    "CR-1001": {bloodGroup: "AB-", addressLine: "7 Mill Lane", city: "Alderbrook", lat: 52.043120, lon: -1.289410, phone: "555-0101", email: "alex.morgan@example.org", insurerKey: "insurer", memberNo: "MHM-55102", emergencyName: "Jamie Morgan", emergencyPhone: "555-0177"},
    "CR-1002": {bloodGroup: "O+", addressLine: "31 Harbour Row", city: "Alderbrook", lat: 52.037840, lon: -1.278150, phone: "555-0102", email: "sam.lee@example.org", insurerKey: "insurer", memberNo: "MHM-55217", emergencyName: "Chris Lee", emergencyPhone: "555-0178"},
    "CR-1003": {bloodGroup: "A+", addressLine: "5 Orchard Close", city: "Alderbrook", lat: 52.046930, lon: -1.295220, phone: "555-0103", email: "maria.rossi@example.org", insurerKey: "insurer", memberNo: "MHM-55388", emergencyName: "Luca Rossi", emergencyPhone: "555-0179"},
    "CR-1004": {bloodGroup: "B-", addressLine: "5 Orchard Close", city: "Alderbrook", lat: 52.046930, lon: -1.295220, phone: null, email: null, insurerKey: "insurer", memberNo: "MHM-55401", emergencyName: "Maria Rossi", emergencyPhone: "555-0103"},
  };

  /** The fields a reset puts back to the seed (the profile part of a patient). */
  static PROFILE_FIELDS = ["bloodGroup", "addressLine", "city", "lat", "lon", "phone", "email", "insurerKey", "memberNo", "emergencyName", "emergencyPhone"];

  static ITEMS = [
    {patientId: "CR-1001", kind: "allergy", label: "Penicillin", detail: "Rash and swelling (2019).", status: "verified"},
    {patientId: "CR-1001", kind: "condition", label: "Asthma", detail: "Mild, since childhood.", status: "verified"},
    {patientId: "CR-1001", kind: "medicine", label: "Salbutamol inhaler 100 mcg", detail: "Two puffs when needed.", status: "self_reported"},
    {patientId: "CR-1001", kind: "vaccination", label: "Influenza 2026", detail: "Given at Linden Pharmacy, October 2026.", status: "pending_review", evidence: "Vaccination card"},
    {patientId: "CR-1002", kind: "note", label: "No known allergies", detail: "", status: "self_reported"},
    {patientId: "CR-1002", kind: "medicine", label: "Cetirizine 10 mg", detail: "One a day in hay-fever season.", status: "self_reported"},
    {patientId: "CR-1003", kind: "condition", label: "Type 2 diabetes", detail: "Diagnosed 2021.", status: "verified"},
    {patientId: "CR-1003", kind: "medicine", label: "Metformin 500 mg", detail: "One tablet twice a day.", status: "verified"},
    {patientId: "CR-1003", kind: "condition", label: "High cholesterol", detail: "Watching it with the clinic.", status: "self_reported"},
    {patientId: "CR-1004", kind: "allergy", label: "Peanuts", detail: "Carries an adrenaline pen.", status: "verified"},
    {patientId: "CR-1004", kind: "vaccination", label: "MMR (two doses)", detail: "Childhood schedule.", status: "self_reported"},
  ];

  static RECORDS = [
    {patientId: "CR-1001", issuerKey: "clinic", issuerRef: "WS-V-3K8P", version: 1, kind: "visit_note", title: "Visit note: asthma review",
      summary: {date: "2026-11-18", doctor: "Dr Priya Raman", text: "Asthma well controlled. Keep the reliever inhaler. Review in 6 months."}},
    {patientId: "CR-1002", issuerKey: "lab", issuerRef: "CPD-RP-4M7Q", version: 1, kind: "lab_report", title: "Full blood count (CBC)",
      summary: {date: "2026-11-09", test: "LAB-CBC", text: "All values in the reference range."}},
    {patientId: "CR-1003", issuerKey: "lab", issuerRef: "CPD-RP-9N2X", version: 1, kind: "lab_report", title: "HbA1c",
      summary: {date: "2026-10-23", test: "LAB-HBA1C", flags: ["HbA1c: H"], text: "HbA1c is high. Discuss the result with your doctor."}},
    {patientId: "CR-1004", issuerKey: "hospital", issuerRef: "APT-U7VU2C", version: 1, kind: "visit_note", title: "Paediatrics follow-up",
      summary: {date: "2026-11-02", doctor: "Dr Kofi Mensah", text: "Growing well. Peanut allergy plan reviewed with the guardian."}},
  ];

  static NOTIFICATIONS = [
    {patientId: "CR-1001", fromKey: "clinic", kind: "record", title: "Willow Street Family Clinic added your visit note", body: "Your asthma review note from 18 Nov is in your profile.", linkRef: "WS-V-3K8P"},
    {patientId: "CR-1001", fromKey: "lab", kind: "basket", title: "Clearpath Diagnostics added a bill to your claim basket", body: "Full blood count (CBC), €18.00. Choose what to send to your insurer.", linkRef: "CPD-INV-2Q7D"},
  ];

  static BASKET = [
    {patientId: "CR-1001", providerKey: "clinic", providerRef: "WS-INV-8D2F", serviceCode: "GP-VISIT", description: "GP visit: asthma review", amountCents: 4500, serviceDate: "2026-11-18", withRecord: "WS-V-3K8P"},
    {patientId: "CR-1001", providerKey: "lab", providerRef: "CPD-INV-2Q7D", serviceCode: "LAB-CBC", description: "Full blood count (CBC)", amountCents: 1800, serviceDate: "2026-11-19", withRecord: null},
  ];

  static THREADS = [
    {patientId: "CR-1001", partyKey: "insurer", subject: "Your GP visit of 18 Nov", messages: [
      {author: "party", body: "When you send the GP visit from 18 Nov, please include the visit note so we can process it quickly."},
    ]},
  ];

  /**
   * Make a small valid one-page PDF with a few lines of text (Helvetica).
   *
   * :param lines: The text lines (ASCII).
   * :return: The PDF bytes.
   */
  static pdf(lines) {
    const escape = (text) => String(text).replace(/[^\x20-\x7e]/g, "?").replace(/([\\()])/g, "\\$1");
    const stream = ["BT", "/F1 13 Tf", "56 780 Td", "16 TL", ...lines.map((line) => `(${escape(line)}) Tj T*`), "ET"].join("\n");
    const objects = [
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
      `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    ];
    let out = "%PDF-1.4\n";
    const offsets = [];
    objects.forEach((body, index) => {
      offsets.push(Buffer.byteLength(out));
      out += `${index + 1} 0 obj\n${body}\nendobj\n`;
    });
    const xref = Buffer.byteLength(out);
    out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    out += offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
    out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(out, "latin1");
  }

  /**
   * :param patientId: The patient.
   * :param owner: "patient" or "issuer".
   * :param issuerKey: The issuer's site key, or null.
   * :param title: The title.
   * :param lines: The PDF's text lines.
   * :return: A documents row.
   */
  static document(patientId, owner, issuerKey, title, lines) {
    const data = CareSeed.pdf(["Alderbrook (fictional demo document)", "", title, ...lines]);
    return {patientId, owner, issuerKey, title, mime: "application/pdf", sizeBytes: data.length, sha256: createHash("sha256").update(data).digest("hex"), data};
  }

  /**
   * Write the v2 seed through a repository's generic table methods. The patients must
   * already exist; their profile fields are set here.
   *
   * :param repo: A repository with update(table, key, values) and insert(table, values).
   * :return: A promise of the counts written.
   */
  static async write(repo) {
    for (const [id, profile] of Object.entries(CareSeed.PROFILES)) {
      await repo.update("patients", id, profile);
    }
    const reviewedAt = "2026-11-10T10:00:00.000Z";
    for (const item of CareSeed.ITEMS) {
      let evidenceDocId = null;
      if (item.evidence) {
        const doc = await repo.insert("documents", CareSeed.document(item.patientId, "patient", null, item.evidence, [item.label, item.detail]));
        evidenceDocId = doc.id;
      }
      const verified = item.status === "verified";
      await repo.insert("profileItems", {
        patientId: item.patientId, kind: item.kind, label: item.label, detail: item.detail, status: item.status,
        evidenceDocId: evidenceDocId, reviewedBy: verified ? "Registry desk" : null, reviewedAt: verified ? reviewedAt : null, reviewNote: null,
      });
    }
    const docByRecord = {};
    for (const record of CareSeed.RECORDS) {
      const doc = await repo.insert("documents", CareSeed.document(record.patientId, "issuer", record.issuerKey, record.title, [`Date: ${record.summary.date}`, record.summary.text]));
      docByRecord[record.issuerRef] = doc.id;
      await repo.insert("recordCopies", {...record, documentId: doc.id, superseded: false});
    }
    for (const note of CareSeed.NOTIFICATIONS) {
      await repo.insert("notifications", {...note, readAt: null});
    }
    for (const item of CareSeed.BASKET) {
      const {withRecord, ...rest} = item;
      await repo.insert("basketItems", {...rest, documentIds: withRecord ? [docByRecord[withRecord]] : [], include: true, status: "draft", claimRef: null, note: null});
    }
    for (const thread of CareSeed.THREADS) {
      const {messages, ...rest} = thread;
      const row = await repo.insert("threads", {...rest, status: "open"});
      for (const message of messages) {
        await repo.insert("threadMessages", {threadId: row.id, author: message.author, body: message.body, documentId: null});
      }
    }
    return {profileItems: CareSeed.ITEMS.length, recordCopies: CareSeed.RECORDS.length, notifications: CareSeed.NOTIFICATIONS.length, basketItems: CareSeed.BASKET.length, threads: CareSeed.THREADS.length};
  }
}
