import { RegistryData } from "./registry-data.js";

/**
 * The registry's published snapshot, in memory: every listing (without keys) and the
 * changelog, as of this site's last release.
 *
 * It is the fallback when the registry's own server (server/, with its own database)
 * cannot be reached, and the store the Node tests use. LiveRegistryStore below reads the
 * server instead, through the same async methods. Both are read-only: listings change
 * only by a registry decision on the server.
 */
export class RegistryStore {
  /**
   * Make the store the page uses: the server when the page can reach one, else the
   * snapshot.
   *
   * :return: The store.
   */
  static forPage() {
    const snapshot = new RegistryStore();
    return LiveRegistryStore.canUse() ? new LiveRegistryStore(LiveRegistryStore.API, snapshot) : snapshot;
  }

  /**
   * Make the store the action bridge uses. The same as the page's: the bridge frame runs
   * on this site's origin too.
   *
   * :return: The store.
   */
  static forBridge() {
    return RegistryStore.forPage();
  }

  /**
   * Where this store's data comes from, for the agents and the page.
   *
   * :return: A short description.
   */
  get dataSource() {
    return "the registry's published snapshot in this site";
  }

  /**
   * The note the page shows about the data, or "" for none.
   *
   * :return: The note.
   */
  get notice() {
    return "";
  }

  /**
   * Read every listing.
   *
   * :return: A promise of a fresh list of listings.
   */
  async listings() {
    return RegistryData.snapshot();
  }

  /**
   * Read the changelog.
   *
   * :return: A promise of a fresh list, oldest first.
   */
  async changelog() {
    return structuredClone(RegistryData.CHANGELOG);
  }
}

/**
 * The registry's own server, reached at the same-origin path /registry/api/ (the hosting
 * forwards it to the server, which has its own database).
 *
 * The first read decides the mode. When the server answers, every read goes to it
 * ("live"). When it cannot be reached, the store uses the published snapshot for the rest
 * of the visit ("demo") and the page says so.
 */
export class LiveRegistryStore {
  /** The server's path, on this site's own origin. */
  static API = "/registry/api";

  /** How long to wait for the server, in milliseconds. */
  static TIMEOUT_MS = 8000;

  /** What the page shows when the server cannot be reached. */
  static DEMO_NOTICE = "Live registry unavailable, showing the registry's published snapshot (demo data). CareID sign-in needs the live registry.";

  /**
   * Create the store.
   *
   * :param api: The server's base path or URL.
   * :param fallback: The snapshot store to use when the server cannot be reached.
   * :param fetchFn: The fetch function, for tests.
   */
  constructor(api, fallback, fetchFn = null) {
    this.api = api.replace(/\/$/, "");
    this.fallback = fallback;
    this.fetchFn = fetchFn;
    // "pending" until the first read, then "live" or "demo".
    this.mode = "pending";
  }

  /**
   * Say whether this browser page can reach a same-origin server at all.
   *
   * :return: True on an http or https page with fetch.
   */
  static canUse() {
    return typeof window !== "undefined"
      && typeof fetch === "function"
      && typeof location !== "undefined"
      && /^https?:$/.test(location.protocol);
  }

  /**
   * Where this store's data comes from, for the agents and the page.
   *
   * :return: A short description.
   */
  get dataSource() {
    return this.mode === "demo"
      ? "the registry's published snapshot (demo data: the registry's server could not be reached)"
      : "the live registry";
  }

  /**
   * The note the page shows about the data, or "" for none.
   *
   * :return: The note.
   */
  get notice() {
    return this.mode === "demo" ? LiveRegistryStore.DEMO_NOTICE : "";
  }

  /**
   * Read every listing from the server, else the snapshot.
   *
   * :return: A promise of the listings.
   */
  async listings() {
    return this.read("providers", LiveRegistryStore.isListings, () => this.fallback.listings());
  }

  /**
   * Read the changelog from the server, else the snapshot.
   *
   * :return: A promise of the changelog.
   */
  async changelog() {
    return this.read("changelog", LiveRegistryStore.isChangelog, () => this.fallback.changelog());
  }

  /**
   * Read one list from the server; on any failure, switch to the snapshot for the rest
   * of the visit.
   *
   * :param path: The path after the API base.
   * :param valid: Checks the answer's shape.
   * :param fallback: Gives the snapshot's answer.
   * :return: A promise of the list.
   */
  async read(path, valid, fallback) {
    if (this.mode !== "demo") {
      try {
        const answer = await this.request(path);
        if (!valid(answer)) {
          throw new Error(`The server's answer to ${path} has the wrong shape.`);
        }
        this.mode = "live";
        return answer;
      } catch (error) {
        console.warn("Registry server unavailable; using the published snapshot.", error);
        this.mode = "demo";
      }
    }
    return fallback();
  }

  /**
   * :param answer: The server's answer.
   * :return: True when it is a list of listings.
   */
  static isListings(answer) {
    return Array.isArray(answer) && answer.every((row) => row && typeof row.key === "string"
      && typeof row.name === "string" && typeof row.origin === "string" && typeof row.status === "string");
  }

  /**
   * :param answer: The server's answer.
   * :return: True when it is a list of changelog entries.
   */
  static isChangelog(answer) {
    return Array.isArray(answer) && answer.every((row) => row && typeof row.date === "string" && typeof row.decision === "string");
  }

  /**
   * GET from the server.
   *
   * :param path: The path after the API base.
   * :return: A promise of the parsed JSON answer.
   * :raises Error: On a network error, a timeout, a non-JSON answer or a non-2xx status.
   */
  async request(path) {
    const fetchFn = this.fetchFn || fetch;
    const response = await fetchFn(`${this.api}/${path}`, {
      method: "GET",
      headers: {accept: "application/json"},
      signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(LiveRegistryStore.TIMEOUT_MS) : undefined,
    });
    const type = response.headers.get("content-type") || "";
    if (!type.includes("application/json")) {
      throw new Error(`The server answered ${response.status} without JSON.`);
    }
    if (!response.ok) {
      throw new Error(`The server answered ${response.status}.`);
    }
    return response.json();
  }
}
