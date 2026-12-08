import { HospitalData } from "./hospital-data.js";
import { HospitalRules } from "./hospital-rules.js";
import { HospitalV2 } from "./hospital-v2.js";

/**
 * Entirely local, synthetic hospital data for the static portfolio demo. There is no fetch,
 * API URL, account, signing key or remote delivery path in this module. Writes use the same
 * pure validation rules as the source hospital and persist only in this browser profile.
 */
export class HospitalStore {
  static STORAGE_NAME = "carerelay-synthetic-hospital-v1";

  constructor(now = () => new Date(), storage = null) {
    this.now = now;
    this.storage = storage;
    this.initialize();
    this.load();
  }

  static create() {
    let storage = null;
    try {
      storage = globalThis.localStorage || null;
    } catch {
      // The complete demo still works in memory when browser storage is unavailable.
    }
    return new HospitalStore(() => new Date(), storage);
  }

  get dataSource() {
    return "synthetic data stored only in this browser";
  }

  get notice() {
    return "Synthetic local data · No hospital API, patient account, partner service or AI provider is connected.";
  }

  get live() {
    return true;
  }

  freshSlots() {
    const today = HospitalRules.today(this.now()).date;
    return HospitalRules.slotRows(today, HospitalRules.addDays(today, HospitalData.BOOKING_DAYS - 1), HospitalData.SPECIALISTS);
  }

  initialize() {
    this.snapshot = HospitalRules.seedSnapshot();
    this.claims = [];
    this.bloodRequests = [];
    this.sequence = 1;
    const slots = this.freshSlots();
    this.appointments = [
      ["DEMO-APT-001", "DEMO-PATIENT-01", "cardiology"],
      ["DEMO-APT-002", "DEMO-PATIENT-02", "orthopaedics"],
      ["DEMO-APT-003", "DEMO-PATIENT-03", "paediatrics"],
    ].map(([id, patientId, departmentId]) => {
      const slot = slots.find((row) => row.departmentId === departmentId && row.date > HospitalRules.today(this.now()).date);
      const department = HospitalData.DEPARTMENTS.find((row) => row.id === departmentId);
      const specialist = HospitalData.SPECIALISTS.find((row) => row.id === slot.specialistId);
      return {
        id, patientId, slotId: slot.id, date: slot.date, time: slot.time,
        department: department.name, departmentId, specialist: specialist.name,
        specialistId: slot.specialistId, status: "booked", claim: null, claimNote: null,
      };
    });
  }

  load() {
    if (!this.storage) {
      return;
    }
    try {
      const saved = JSON.parse(this.storage.getItem(HospitalStore.STORAGE_NAME) || "null");
      if (saved?.version === 1 && Array.isArray(saved.appointments) && Array.isArray(saved.claims) && Array.isArray(saved.bloodRequests)) {
        this.snapshot = saved.snapshot;
        this.appointments = saved.appointments;
        this.claims = saved.claims;
        this.bloodRequests = saved.bloodRequests;
        this.sequence = saved.sequence;
      }
    } catch {
      this.initialize();
    }
  }

  save() {
    try {
      this.storage?.setItem(HospitalStore.STORAGE_NAME, JSON.stringify({
        version: 1,
        snapshot: this.snapshot,
        appointments: this.appointments,
        claims: this.claims,
        bloodRequests: this.bloodRequests,
        sequence: this.sequence,
      }));
    } catch {
      // Storage is best-effort. The current in-memory session remains fully functional.
    }
  }

  async state() {
    return HospitalRules.publicState(this.snapshot, this.now());
  }

  openSlots() {
    const taken = new Set(this.appointments.filter((row) => row.status !== "cancelled").map((row) => row.slotId));
    return this.freshSlots().filter((row) => !taken.has(row.id));
  }

  async findSlots(args) {
    return HospitalRules.findSlots(this.openSlots(), this.snapshot.specialists, args, this.now());
  }

  async v2(kind, args) {
    if (kind === "find") {
      return HospitalV2.findCare(args.condition, this.dataSource);
    }
    if (kind === "wards") {
      return HospitalV2.wards(this.snapshot.wards, [], this.dataSource);
    }
    const now = HospitalRules.today(this.now());
    const open = this.openSlots().filter((row) => row.date > now.date || row.time > now.time);
    if (!args.date) {
      return HospitalV2.earliest(open, args, this.dataSource);
    }
    const bad = HospitalV2.checkDate(args.date, this.now());
    return bad || (args.time ? HospitalV2.checkTime(open, args, this.dataSource) : HospitalV2.onDate(open, args, this.dataSource));
  }

  overview() {
    return {
      ok: true,
      appointments: structuredClone(this.appointments),
      claims: structuredClone(this.claims),
      bloodRequests: structuredClone(this.bloodRequests),
    };
  }

  authenticate(code) {
    return code === HospitalData.DEMO_STAFF_CODE
      ? null
      : {ok: false, reason: "Use the visible front-desk demo code. This is a local demonstration, not staff authentication."};
  }

  async staff(code, method, path, body = undefined) {
    const refused = this.authenticate(code);
    if (refused) {
      return refused;
    }
    if (method === "GET" && path === "staff/overview") {
      return this.overview();
    }
    if (method === "POST" && path === "staff/reset-demo") {
      this.initialize();
      this.save();
      return {...this.overview(), reset: {appointments: this.appointments.length, slots: this.freshSlots().length}};
    }
    if (method === "POST" && path === "staff/er") {
      const check = HospitalRules.checkErUpdate(body);
      if (!check.ok) {
        return check;
      }
      this.snapshot.er = {...check.er, updatedAt: this.now().toISOString()};
      this.save();
      return this.state();
    }
    const complete = /^appointments\/([^/]+)\/complete$/.exec(path);
    if (method === "POST" && complete) {
      return this.completeAppointment(decodeURIComponent(complete[1]), body);
    }
    if (method === "POST" && path === "blood-requests") {
      return this.createBloodRequest(body);
    }
    return {ok: false, reason: "That action is not part of this offline provider demo."};
  }

  completeAppointment(id, body) {
    const appointment = this.appointments.find((row) => row.id === id);
    if (!appointment) {
      return {ok: false, reason: "No such synthetic appointment."};
    }
    if (appointment.status !== "booked") {
      return {ok: false, reason: `This appointment is already ${appointment.status}. Reset the demo to begin again.`};
    }
    const check = HospitalRules.checkCompletion(body || {});
    if (!check.ok) {
      return check;
    }
    const priced = HospitalRules.services(check.completion);
    const claim = {
      code: `DEMO-BILL-${String(this.sequence++).padStart(3, "0")}`,
      patientId: appointment.patientId,
      memberNumber: "synthetic-entry",
      services: priced.services.map((line) => ({code: line.code, quantity: line.quantity})),
      total: HospitalRules.euro(priced.totalCents),
      status: "local only",
      lastError: null,
      attempts: 0,
      sentAt: null,
      createdAt: this.now().toISOString(),
    };
    appointment.status = "completed";
    appointment.claim = {code: claim.code, status: claim.status, total: claim.total};
    appointment.claimNote = "Added to this browser's synthetic claim list; nothing was transmitted.";
    this.claims.unshift(claim);
    this.save();
    return {ok: true, claim, claimNote: appointment.claimNote};
  }

  createBloodRequest(body) {
    const check = HospitalRules.checkBloodRequest(body, this.now());
    if (!check.ok) {
      return check;
    }
    const request = {
      ref: `DEMO-BLOOD-${String(this.sequence++).padStart(3, "0")}`,
      ...check.request,
      donorsStatus: "local_only",
      attempts: 0,
      lastError: null,
      sentAt: null,
      createdAt: this.now().toISOString(),
    };
    this.bloodRequests.unshift(request);
    this.save();
    return {ok: true, request: structuredClone(request)};
  }
}
