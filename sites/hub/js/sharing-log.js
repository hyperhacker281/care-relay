// The sharing log: every partner contact and every private API call this tab made,
// kept in sessionStorage (gone when the tab closes). Never holds a token.

/**
 * A list of what the hub shared, with whom and when.
 */
export class SharingLog {
  /** The sessionStorage key. */
  static KEY = "carerelay.hub.sharing-log";

  /** Most entries kept. */
  static LIMIT = 200;

  /**
   * :param storage: Storage to use (default sessionStorage; null keeps it in memory).
   */
  constructor(storage = undefined) {
    this.memory = [];
    this.listeners = [];
    if (storage !== undefined) {
      this.storage = storage;
    } else {
      try {
        this.storage = typeof sessionStorage === "undefined" ? null : sessionStorage;
      } catch (error) {
        this.storage = null;
      }
    }
    if (this.storage) {
      try {
        this.memory = JSON.parse(this.storage.getItem(SharingLog.KEY) || "[]");
      } catch (error) {
        this.memory = [];
      }
    }
  }

  /**
   * Add an entry.
   *
   * :param entry: {kind: "partner"|"api", org, outcome, detail}.
   * :return: The stored entry, with its time.
   */
  add(entry) {
    const stored = {
      time: new Date().toISOString(),
      kind: entry.kind,
      org: String(entry.org || ""),
      outcome: String(entry.outcome || ""),
      detail: String(entry.detail || "").slice(0, 300),
    };
    this.memory.push(stored);
    this.memory = this.memory.slice(-SharingLog.LIMIT);
    this.save();
    for (const listener of this.listeners) {
      listener();
    }
    return stored;
  }

  /**
   * :return: A copy of the entries, oldest first.
   */
  entries() {
    return this.memory.map((entry) => ({...entry}));
  }

  /**
   * Empty the log.
   */
  clear() {
    this.memory = [];
    this.save();
    for (const listener of this.listeners) {
      listener();
    }
  }

  /**
   * :param listener: Called after every change.
   */
  onChange(listener) {
    this.listeners.push(listener);
  }

  /**
   * Write the entries to storage, when there is one.
   */
  save() {
    if (!this.storage) {
      return;
    }
    try {
      this.storage.setItem(SharingLog.KEY, JSON.stringify(this.memory));
    } catch (error) {
      // Storage blocked: the log stays in memory for this page.
    }
  }
}
