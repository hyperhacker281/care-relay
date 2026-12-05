import { InsurerLedger } from "../../js/claim-desk.js";

/**
 * Meridian's data in memory, with the same interface as PgRepository. Used by the tests,
 * which run without Postgres. Writes run one at a time, like the database's row locks.
 */
export class MemoryRepository {
  constructor() {
    this.ledger = MemoryRepository.ledger(false);
    this.queue = Promise.resolve();
    this.v2 = MemoryRepository.emptyV2();
  }

  /**
   * :param demo: True for the demo history (members, claims, pre-approvals); false for
   *   the clean default: plans and rules only, no members.
   * :return: A ledger.
   */
  static ledger(demo) {
    if (demo) {
      return InsurerLedger.seeded();
    }
    const ledger = new InsurerLedger();
    ledger.members = new Map();
    return ledger;
  }

  static emptyV2() {
    return {items: new Map(), documents: [], requests: [], nextId: 1};
  }

  // ---- v2: claim items, documents, document requests -----------------------------------

  async addClaimV2(claimCode, items, documents) {
    this.v2.items.set(claimCode, structuredClone(items));
    for (const doc of documents) {
      await this.addDocument(claimCode, doc);
    }
  }

  async claimItems(claimCode) {
    return structuredClone(this.v2.items.get(claimCode) || []);
  }

  async addDocument(claimCode, doc) {
    if (this.v2.documents.some((row) => row.claimCode === claimCode && row.sha256 === doc.sha256)) {
      return null;
    }
    const row = {id: this.v2.nextId++, claimCode, title: doc.title, mime: doc.mime, sha256: doc.sha256, data: Buffer.from(doc.data), createdAt: new Date().toISOString()};
    this.v2.documents.push(row);
    return {...row, data: undefined};
  }

  async documents(claimCode) {
    return this.v2.documents.filter((row) => claimCode === undefined || row.claimCode === claimCode).map(({data, ...row}) => ({...row, bytes: data.length}));
  }

  async document(id) {
    const row = this.v2.documents.find((item) => item.id === id);
    return row ? {...row, data: Buffer.from(row.data)} : null;
  }

  async addDocRequest(row) {
    const stored = {id: this.v2.nextId++, status: "open", answer: null, delivery: null, createdAt: new Date().toISOString(), answeredAt: null, ...row};
    this.v2.requests.push(stored);
    return structuredClone(stored);
  }

  async docRequests(where = {}) {
    return structuredClone(this.v2.requests.filter((row) => Object.entries(where).every(([key, value]) => row[key] === value)));
  }

  async updateDocRequest(id, fields) {
    const row = this.v2.requests.find((item) => item.id === id);
    Object.assign(row || {}, fields);
    return row ? structuredClone(row) : null;
  }

  reevaluate(claimCode, now) {
    return this.serial(async () => this.ledger.reevaluate(claimCode, now));
  }

  async migrate() {}

  async ping() {
    return true;
  }

  async close() {}

  /**
   * Run a write after the ones before it.
   *
   * :param run: The write.
   * :return: A promise of its result.
   */
  serial(run) {
    const result = this.queue.then(run, run);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }

  async reference() {
    return structuredClone(this.ledger.reference);
  }

  receiveClaim(claim, verification, receivedAt, hold = null) {
    return this.serial(async () => this.ledger.receiveClaim(claim, verification, receivedAt, hold));
  }

  logInbox(entry) {
    return this.serial(async () => this.ledger.logInbox(entry));
  }

  async member(patientId) {
    return this.ledger.member(patientId);
  }

  async dependantsOf(patientId) {
    return this.ledger.dependantsOf(patientId);
  }

  async claimsFor(patientId) {
    return this.ledger.claimsFor(patientId);
  }

  async preApprovalsFor(patientId) {
    return this.ledger.preApprovalsFor(patientId);
  }

  requestPreApproval(patientId, body, now) {
    return this.serial(async () => this.ledger.requestPreApproval(patientId, body, now));
  }

  decidePreApproval(id, decision, note, now) {
    return this.serial(async () => this.ledger.decidePreApproval(id, decision, note, now));
  }

  /**
   * Put the data back to the clean default (no members), or with demo as seeded.
   *
   * :param options: {demo}: true for the patient demo data.
   * :return: A promise of {claims, preApprovals, members}: how many were written.
   */
  resetDemo({demo = false} = {}) {
    return this.serial(async () => {
      this.ledger = MemoryRepository.ledger(demo);
      this.v2 = MemoryRepository.emptyV2();
      return {claims: this.ledger.claims.length, preApprovals: this.ledger.preApprovals.length, members: this.ledger.members.size};
    });
  }

  async staffQueue() {
    return this.ledger.staffQueue();
  }
}
