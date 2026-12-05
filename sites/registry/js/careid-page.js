import { CareIdClient } from "../lib/careid-client.js";

/**
 * The CareID page's sign-in test: signs a demo patient in with the registry, shows the
 * token's decoded header and claims, checks its signature in the browser against the
 * registry's published key, and can ask the registry to introspect it.
 *
 * The token is never stored: it lives in this object until the visitor clears it or
 * leaves the page. No assistant runs on this page.
 */
export class CareIdPage {
  /** The registry API, on this site's own origin (the hosting forwards it). */
  static API = "/registry/api";

  /** The registry's published public keys, on this site. */
  static JWKS = "./.well-known/jwks.json";

  /**
   * :param doc: The page's document.
   * :param client: A CareIdClient that keeps nothing.
   */
  constructor(doc, client) {
    this.doc = doc;
    this.client = client;
    this.token = null;
    this.timer = null;
  }

  /** Connect the form and the buttons. */
  start() {
    this.byId("signin-form").addEventListener("submit", this.onSignIn.bind(this));
    this.byId("signin-clear").addEventListener("click", this.clear.bind(this));
    this.byId("signin-introspect").addEventListener("click", this.onIntrospect.bind(this));
    for (const button of this.doc.querySelectorAll("[data-fill-id]")) {
      button.addEventListener("click", this.fill.bind(this, button.dataset.fillId, button.dataset.fillPassword));
    }
  }

  /**
   * Put a demo account into the form.
   *
   * :param id: The patient ID.
   * :param password: The demo password.
   */
  fill(id, password) {
    this.byId("signin-id").value = id;
    this.byId("signin-password").value = password;
    this.byId("signin-id").focus();
  }

  /**
   * Sign in and show the token's claims.
   *
   * :param event: The submit event.
   */
  async onSignIn(event) {
    event.preventDefault();
    const status = this.byId("signin-status");
    const button = this.byId("signin-submit");
    status.textContent = "Asking the registry…";
    button.disabled = true;
    const answer = await this.client.requestToken(this.byId("signin-id").value, this.byId("signin-password").value);
    button.disabled = false;
    this.byId("signin-password").value = "";
    if (!answer.ok) {
      this.clear();
      status.textContent = answer.reason;
      return;
    }
    this.token = answer.token;
    status.textContent = `Signed in as ${answer.patient.name} (${answer.patient.id}). The token is shown decoded below and kept nowhere.`;
    await this.render();
  }

  /** Show the decoded token and check its signature. */
  async render() {
    const decoded = CareIdClient.decode(this.token);
    const panel = this.byId("token-panel");
    panel.hidden = false;
    this.byId("token-header").textContent = JSON.stringify(decoded.header, null, 2);
    this.byId("token-claims").textContent = JSON.stringify(decoded.payload, null, 2);
    this.byId("token-size").textContent = `${this.token.length} characters, three base64url parts: header.claims.signature`;
    this.byId("token-introspection").textContent = "";
    this.tick();
    clearInterval(this.timer);
    this.timer = setInterval(this.tick.bind(this), 1000);
    const signature = this.byId("token-signature");
    signature.textContent = "Checking the signature…";
    try {
      const valid = await CareIdPage.checkSignature(this.token, decoded.header.kid);
      signature.textContent = valid
        ? `Signature valid: signed by the registry key ${decoded.header.kid}, checked in your browser against ${CareIdPage.JWKS}.`
        : "Signature NOT valid for the registry's published key.";
      signature.className = valid ? "good" : "bad";
    } catch (error) {
      signature.textContent = "The signature could not be checked in this browser.";
      signature.className = "";
    }
  }

  /** Update the time left. */
  tick() {
    if (!this.token) {
      return;
    }
    const left = Math.round(CareIdClient.decode(this.token).payload.exp - Date.now() / 1000);
    this.byId("token-expiry").textContent = left > 0
      ? `Expires in ${Math.floor(left / 60)} min ${String(left % 60).padStart(2, "0")} s.`
      : "Expired. Providers now refuse it.";
  }

  /**
   * Ask the registry whether the token is active.
   */
  async onIntrospect() {
    const out = this.byId("token-introspection");
    if (!this.token) {
      return;
    }
    out.textContent = "Asking the registry…";
    try {
      const response = await fetch(`${CareIdPage.API}/careid/introspect`, {
        method: "POST",
        headers: {"content-type": "application/json", accept: "application/json"},
        body: JSON.stringify({token: this.token}),
      });
      out.textContent = JSON.stringify(await response.json(), null, 2);
    } catch (error) {
      out.textContent = "The registry could not be reached.";
    }
  }

  /** Forget the token and hide it. */
  clear() {
    this.token = null;
    clearInterval(this.timer);
    this.byId("token-panel").hidden = true;
    for (const id of ["token-header", "token-claims", "token-signature", "token-expiry", "token-introspection"]) {
      this.byId(id).textContent = "";
    }
    this.byId("signin-status").textContent = "";
  }

  /**
   * Check an ES256 token's signature with WebCrypto against the published key.
   *
   * :param token: The compact JWS.
   * :param kid: The key id from its header.
   * :return: A promise of true when the signature is valid.
   */
  static async checkSignature(token, kid) {
    const jwks = await (await fetch(CareIdPage.JWKS)).json();
    const jwk = jwks.keys.find((key) => key.kid === kid);
    if (!jwk) {
      return false;
    }
    const key = await crypto.subtle.importKey("jwk", {kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y}, {name: "ECDSA", namedCurve: "P-256"}, false, ["verify"]);
    const [header, payload, signature] = token.split(".");
    const bytes = (text) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(text.length / 4) * 4, "=")), (c) => c.charCodeAt(0));
    return crypto.subtle.verify({name: "ECDSA", hash: "SHA-256"}, key, bytes(signature), new TextEncoder().encode(`${header}.${payload}`));
  }

  /**
   * :param id: An element id.
   * :return: The element.
   */
  byId(id) {
    return this.doc.getElementById(id);
  }
}

if (typeof window !== "undefined") {
  // storage null: this test box keeps no token anywhere.
  new CareIdPage(document, new CareIdClient({apiBase: CareIdPage.API, storage: null})).start();
}
