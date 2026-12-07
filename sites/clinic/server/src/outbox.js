/**
 * Sends the clinic's signed server-to-server messages: prescriptions to a pharmacy's
 * inbox, lab orders to Clearpath's inbox, and records, bills (basket.add) and notifications to
 * the registry (the hospital's outbox pattern, with the receiver's URL stored on each
 * message). Never anything to the insurer: bills go to the patient's claim basket and the
 * patient chooses what to send (docs/care-v2.md rule 4; a stored "claim" is refused). Each
 * message is stored first (the stored body is the exact body signed and sent), then sent
 * at once; one that fails is kept "queued" and retried with backoff, until it is "sent"
 * or, after MAX_ATTEMPTS, "failed". Receivers should treat the rx code, order code or
 * bill code as the idempotency key.
 */
export class Outbox {
  static API_HOST = "https://carerelay-api.ritechy.com";
  static MAX_ATTEMPTS = 10;
  static TIMEOUT_MS = 8000;

  /**
   * :param options: repo, signer (or null), fetchFn, now (ms), log, provider (site key).
   */
  constructor(options) {
    this.repo = options.repo;
    this.signer = options.signer ?? null;
    this.fetchFn = options.fetchFn ?? fetch;
    this.now = options.now ?? Date.now;
    this.log = options.log ?? (() => undefined);
    this.provider = options.provider ?? "clinic";
    this.inFlight = new Set();
    this.timer = null;
  }

  /**
   * Hard rule (docs/care-v2.md rule 4): a provider never sends a claim, bill or document to
   * the insurer. Whatever kind or URL a stored message carries, one for the insurer is never sent.
   *
   * :param kind: The message kind.
   * :param url: Where it would go.
   * :return: True when the message would go to the insurer.
   */
  static toInsurer(kind, url) {
    return kind === "claim" || /\/insurer(\/|$)/.test(String(url ?? ""));
  }

  /**
   * :param attempts: Attempts made so far, at least 1.
   * :return: Milliseconds to wait before the next one: 1, 2, 4 ... minutes, at most 30.
   */
  static backoff(attempts) {
    return Math.min(60000 * 2 ** Math.max(0, attempts - 1), 30 * 60000);
  }

  /**
   * Send one stored message now, unless it is already being sent.
   *
   * :param item: {kind: "prescription"|"lab_order"|"basket_add"|..., key (the message id), url,
   *   payload, attempts}.
   * :return: A promise of the stored status after this try.
   */
  async deliver(item) {
    const id = `${item.kind}:${item.key}`;
    if (this.inFlight.has(id)) {
      return "queued";
    }
    this.inFlight.add(id);
    try {
      return await this.attempt(item);
    } finally {
      this.inFlight.delete(id);
    }
  }

  /**
   * :param item: The message.
   * :return: A promise of the new status.
   */
  async attempt(item) {
    const now = this.now();
    if (Outbox.toInsurer(item.kind, item.url)) {
      await this.repo.recordDelivery(item.kind, item.key, {
        status: "failed", attempts: item.attempts, lastError: "refused: a provider never sends claims or documents to the insurer; the patient sends them from the claim basket", nextAttemptAt: null, sentAt: null,
      });
      return "failed";
    }
    if (!this.signer) {
      await this.repo.recordDelivery(item.kind, item.key, {
        status: "queued", attempts: item.attempts, lastError: "signing key not configured",
        nextAttemptAt: new Date(now + 5 * 60000).toISOString(), sentAt: null,
      });
      return "queued";
    }
    let error = null;
    try {
      const response = await this.fetchFn(item.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-carerelay-signature": this.signer.sign(item.payload),
          "x-carerelay-provider": this.provider,
        },
        body: item.payload,
        signal: AbortSignal.timeout(Outbox.TIMEOUT_MS),
      });
      if (response.ok) {
        await this.repo.recordDelivery(item.kind, item.key, {
          status: "sent", attempts: item.attempts + 1, lastError: null, nextAttemptAt: null, sentAt: new Date(now).toISOString(),
        });
        this.log({level: "info", msg: "message sent", kind: item.kind, key: item.key});
        return "sent";
      }
      error = `receiver answered ${response.status}`;
      try {
        const answer = await response.json();
        if (answer && typeof answer.reason === "string") {
          error += `: ${answer.reason.slice(0, 100)}`;
        }
      } catch (ignored) {
        // No JSON reason.
      }
    } catch (failure) {
      error = failure && failure.name === "TimeoutError" ? "receiver timed out" : "receiver unreachable";
    }
    const attempts = item.attempts + 1;
    const status = attempts >= Outbox.MAX_ATTEMPTS ? "failed" : "queued";
    await this.repo.recordDelivery(item.kind, item.key, {
      status: status, attempts: attempts, lastError: error,
      nextAttemptAt: status === "queued" ? new Date(now + Outbox.backoff(attempts)).toISOString() : null, sentAt: null,
    });
    this.log({level: "warn", msg: "message not delivered", kind: item.kind, key: item.key, attempts: attempts, error: error});
    return status;
  }

  /**
   * Retry every queued message that is due.
   *
   * :return: A promise that settles when this round is done.
   */
  async runDue() {
    const due = await this.repo.dueMessages(new Date(this.now()).toISOString());
    for (const item of due) {
      await this.deliver(item);
    }
  }

  /**
   * :param intervalMs: How often to retry.
   */
  start(intervalMs = 30000) {
    this.timer = setInterval(() => {
      this.runDue().catch((error) => this.log({level: "error", msg: "outbox round failed", error: String(error && error.message || error)}));
    }, intervalMs);
    this.timer.unref();
  }

  stop() {
    clearInterval(this.timer);
  }
}
