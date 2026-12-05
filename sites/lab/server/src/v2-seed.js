import { createHash } from "node:crypto";
import { LabData } from "../../js/lab-data.js";
import { LabV2 } from "../../js/lab-v2.js";
import { TinyPdf } from "./pdf.js";

/**
 * The lab's v2 demo records: CR-1001's released full blood count (visit 19 Nov, report
 * CPR-4F8K2N with its PDF, invoice CPD-INV-2Q7D, the same bill that sits in CR-1001's claim
 * basket at the registry), and two visits booked for today so the staff desk has a list.
 */
export class V2Seed {
  static BOOKING = {
    code: "CPB-2M7D4Q", slotId: "CPS-2026-11-19-0800", patientId: "CR-1001", orderCode: "WS-LAB-2M7D", tests: ["LAB-CBC"],
    bookedBy: "patient", requestedBy: null, note: "Tiredness for a month.", grantCode: null, status: "done", createdAt: "2026-11-17T10:00:00.000Z",
  };

  static SLOT = {id: "CPS-2026-11-19-0800", startsAt: "2026-11-19T08:00:00.000Z", minutes: 30, status: "booked"};

  /** :return: Report lines as text, for the PDF. */
  static reportLines(report, booking, patientName, startsAt) {
    const lines = ["# Clearpath Diagnostics", LabData.FACTS.address, "", `Laboratory report ${report.code} (version ${report.version})`,
      `Patient: ${patientName} (${booking.patientId})`, `Sample taken: ${startsAt.slice(0, 10)} ${startsAt.slice(11, 16)}`, `Released: ${report.releasedAt.slice(0, 16).replace("T", " ")}`, ""];
    for (const test of report.results) {
      lines.push(`# ${test.name} (${test.code})`);
      for (const v of test.values) {
        lines.push(v.unit === null ? `${v.analyte}: ${v.value}` : `${v.analyte}: ${v.value} ${v.unit}   ref ${v.referenceRange}${v.flag ? `   ${v.flag}` : ""}`);
      }
      lines.push("");
    }
    lines.push(report.summary.slice(0, 110), report.summary.slice(110, 220), "", "Fictional demo document. Not medical advice.");
    return lines.filter((line, i, all) => line !== "" || all[i - 1] !== "");
  }

  static sha(buffer) {
    return createHash("sha256").update(buffer).digest("hex");
  }

  /** :return: The seeded report (version 1) with its generated PDF. */
  static report() {
    const results = [LabV2.resultRows("LAB-CBC", {haemoglobin: 14.1, wbc: 6.2, platelets: 248, mcv: 88})];
    const report = {code: "CPR-4F8K2N", version: 1, bookingCode: V2Seed.BOOKING.code, patientId: "CR-1001", tests: ["LAB-CBC"], results,
      summary: LabV2.summary(results), note: "", mime: "application/pdf", fileName: "CPR-4F8K2N-v1.pdf", releasedAt: "2026-11-19T15:10:00.000Z"};
    report.file = TinyPdf.page(V2Seed.reportLines(report, V2Seed.BOOKING, "Alex Morgan", V2Seed.SLOT.startsAt));
    report.sha256 = V2Seed.sha(report.file);
    return report;
  }

  /** :return: The seeded invoice with its PDF. */
  static invoice() {
    const lines = [{serviceCode: "LAB-CBC", description: "Full blood count", amountCents: 1800}];
    return {code: "CPD-INV-2Q7D", bookingCode: V2Seed.BOOKING.code, patientId: "CR-1001", lines, totalCents: 1800, version: 1,
      pdf: TinyPdf.page(["# Clearpath Diagnostics", "3 Lantern Row, Alderbrook", "", "Invoice CPD-INV-2Q7D", "Date of service: 2026-11-19", "Patient: Alex Morgan (CR-1001)", "",
        "LAB-CBC  Full blood count  EUR 18.00", "", "Total: EUR 18.00", "", "In your claim basket at Alderbrook Care Registry.", "Fictional demo document."])};
  }

  /**
   * Today's demo visits: the 3rd and 6th open slot of today become booked.
   *
   * :param slots: Today's generated slots.
   * :param today: YYYY-MM-DD.
   * :return: Bookings (status booked).
   */
  static today(slots, today) {
    const mine = slots.filter((slot) => slot.startsAt.startsWith(today) && slot.status === "open");
    const plan = [[2, "CR-1002", ["LAB-LIPID"], "Cholesterol check before a sports medical."], [5, "CR-1003", ["LAB-HBA1C", "CPD-VITD"], "Yearly review."]];
    return plan.filter(([index]) => mine[index]).map(([index, patientId, tests, note], i) => ({
      code: `CPB-S${today.slice(5, 7)}${today.slice(8, 10)}${i + 1}`, slotId: mine[index].id, patientId, orderCode: null, tests, bookedBy: "patient", requestedBy: null,
      note, grantCode: null, status: "booked", createdAt: `${today}T06:00:00.000Z`,
    }));
  }
}
