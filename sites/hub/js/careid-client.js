// CareID browser client, from the Alderbrook Care Registry (CareRelay demo).
//
// COPY this file into your own site; do not import it from the registry's site. It has
// no dependencies and works in any modern browser as an ES module:
//
//   import { CareIdClient } from "./careid-client.js";
//   const careId = new CareIdClient();
//   const signedIn = await careId.login("CR-1001", "fixture-alpha");
//   if (signedIn.ok) {
//     await fetch(url, {headers: careId.authHeader()});   // Authorization: Bearer <token>
//   }
//
// The token is kept in this tab's sessionStorage only (gone when the tab closes) and is
// dropped once it expires. Never put it in an LLM prompt, a tool argument, a tool result
// or a request to a partner site: page code sends it straight to a provider API.
// The registry's API allows browser calls only from the registry's own site and the
// CareRelay patient hub (CORS); other sites call it from their server, or ask the visitor
// to sign in on the hub.

/**
 * Signs a patient in with the Alderbrook Care Registry and keeps the CareID token for
 * this tab.
 */
export class CareIdClient {
  /** The registry's public API. */
  static DEFAULT_API = "https://api.care.example.invalid/registry/api";

  /** The sessionStorage key. */
  static DEFAULT_KEY = "carerelay.careid";

  /** A token this close to its expiry, in seconds, counts as expired. */
  static EXPIRY_MARGIN = 10;

  /**
   * :param options: apiBase (default the public registry API), storage (default this
   *   tab's sessionStorage; null keeps the token in memory only), storageKey, fetchFn
   *   and now (milliseconds clock), the last two for tests.
   */
  constructor(options = {}) {
    this.apiBase = String(options.apiBase || CareIdClient.DEFAULT_API).replace(/\/$/, "");
    this.storageKey = options.storageKey || CareIdClient.DEFAULT_KEY;
    this.fetchFn = options.fetchFn || null;
    this.now = options.now || Date.now;
    this.memory = null;
    if (options.storage !== undefined) {
      this.storage = options.storage;
    } else {
      try {
        this.storage = typeof sessionStorage === "undefined" ? null : sessionStorage;
      } catch (error) {
        this.storage = null;
      }
    }
  }

  /**
   * Ask the registry for a token WITHOUT keeping it anywhere.
   *
   * :param patientId: The CareID, such as CR-1001.
   * :param password: The patient's password.
   * :param scope: Optional list of scopes to ask for; default all the registry grants.
   * :return: A promise of {ok: true, token, expiresAt, patient: {id, name}, scope} or
   *   {ok: false, reason}. Never throws for a refusal or a network failure.
   */
  async requestToken(patientId, password, scope = undefined) {
    const body = {patientId: String(patientId || "").trim(), password: String(password || "")};
    if (scope !== undefined) {
      body.scope = scope;
    }
    let response;
    try {
      response = await (this.fetchFn || fetch)(`${this.apiBase}/careid/login`, {
        method: "POST",
        headers: {"content-type": "application/json", accept: "application/json"},
        body: JSON.stringify(body),
        credentials: "omit",
      });
    } catch (error) {
      return {ok: false, reason: "The registry could not be reached. Try again shortly."};
    }
    let answer = null;
    try {
      answer = await response.json();
    } catch (error) {
      answer = null;
    }
    if (response.ok && answer && typeof answer.token === "string") {
      return {ok: true, token: answer.token, expiresAt: answer.expiresAt, patient: answer.patient, scope: answer.scope};
    }
    const reason = answer && typeof answer.reason === "string" ? answer.reason : `The registry answered ${response.status}.`;
    return {ok: false, reason: reason, status: response.status};
  }

  /**
   * Sign in and keep the token for this tab.
   *
   * :param patientId: The CareID, such as CR-1001.
   * :param password: The patient's password.
   * :param scope: Optional list of scopes to ask for.
   * :return: A promise of {ok: true, patient, scope, expiresAt} (no token: read it with
   *   getToken()) or {ok: false, reason}.
   */
  async login(patientId, password, scope = undefined) {
    const answer = await this.requestToken(patientId, password, scope);
    if (!answer.ok) {
      return answer;
    }
    const session = {token: answer.token, expiresAt: answer.expiresAt, patient: answer.patient, scope: answer.scope};
    this.keep(session);
    return {ok: true, patient: session.patient, scope: session.scope, expiresAt: session.expiresAt};
  }

  /**
   * The kept session, or null when there is none or it has expired (it is then dropped).
   *
   * :return: {token, expiresAt, patient, scope} or null.
   */
  session() {
    let session = this.memory;
    if (!session && this.storage) {
      try {
        session = JSON.parse(this.storage.getItem(this.storageKey) || "null");
      } catch (error) {
        session = null;
      }
    }
    if (!session || typeof session.token !== "string") {
      return null;
    }
    const expires = Date.parse(session.expiresAt);
    if (!Number.isFinite(expires) || expires - CareIdClient.EXPIRY_MARGIN * 1000 <= this.now()) {
      this.logout();
      return null;
    }
    this.memory = session;
    return session;
  }

  /**
   * Swap the current token for a fresh one (the registry keeps the same person and scope),
   * so a conversation in progress is never signed out. Keeps the old token if it fails.
   *
   * :return: A promise of true when renewed.
   */
  async renew() {
    const session = this.session();
    if (!session) {
      return false;
    }
    try {
      const response = await (this.fetchFn || fetch)(`${this.apiBase}/careid/refresh`, {
        method: "POST",
        headers: {authorization: `Bearer ${session.token}`, accept: "application/json"},
        credentials: "omit",
      });
      const answer = await response.json().catch(() => null);
      if (!response.ok || !answer || typeof answer.token !== "string") {
        return false;
      }
      this.keep({token: answer.token, expiresAt: answer.expiresAt, patient: answer.patient, scope: answer.scope});
      return true;
    } catch (error) {
      return false;
    }
  }

  /**
   * Seconds left on the current token (0 when signed out).
   */
  secondsLeft() {
    const session = this.session();
    return session ? Math.max(0, Math.round((Date.parse(session.expiresAt) - this.now()) / 1000)) : 0;
  }

  /**
   * Remember a session in memory and in this tab's storage.
   */
  keep(session) {
    this.memory = session;
    if (this.storage) {
      try {
        this.storage.setItem(this.storageKey, JSON.stringify(session));
      } catch (error) {
        // Storage blocked: the token stays in memory for this page only.
      }
    }
  }

  /**
   * :return: The current CareID token, or null when signed out or expired.
   */
  getToken() {
    const session = this.session();
    return session ? session.token : null;
  }

  /**
   * :return: The signed-in patient {id, name}, or null.
   */
  getPatient() {
    const session = this.session();
    return session ? session.patient : null;
  }

  /**
   * :return: {Authorization: "Bearer <token>"}, or {} when signed out.
   */
  authHeader() {
    const token = this.getToken();
    return token ? {Authorization: `Bearer ${token}`} : {};
  }

  /**
   * Forget the token.
   */
  logout() {
    this.memory = null;
    if (this.storage) {
      try {
        this.storage.removeItem(this.storageKey);
      } catch (error) {
        // Nothing kept.
      }
    }
  }

  /**
   * Read a token's header and claims WITHOUT checking its signature. For display only:
   * providers check the signature on their server against the registry's JWKS.
   *
   * :param token: A compact JWS.
   * :return: {header, payload}, or null when it is not a readable token.
   */
  static decode(token) {
    const parts = String(token || "").split(".");
    if (parts.length !== 3) {
      return null;
    }
    try {
      return {header: CareIdClient.readPart(parts[0]), payload: CareIdClient.readPart(parts[1])};
    } catch (error) {
      return null;
    }
  }

  /**
   * :param part: One base64url part of a token.
   * :return: The parsed JSON.
   */
  static readPart(part) {
    const base64 = part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=");
    const binary = atob(base64);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  }
}
