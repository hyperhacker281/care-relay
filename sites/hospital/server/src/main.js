// Starts the Alderbrook General Hospital API: connects to the hospital's own Postgres,
// creates and seeds its tables, makes the clinic slots, starts the outbox that retries
// signed records, bills for the patient's claim basket and donor requests (never claims to the insurer), then serves /hospital/api/ on PORT (default 8080).
import http from "node:http";
import { HospitalApi } from "./app.js";
import { CareIdVerifier } from "./careid.js";
import { ProviderSigner, SenderVerifier } from "./jws.js";
import { Outbox } from "./outbox.js";
import { PgRepository } from "./pg-repository.js";
import { HospitalService } from "./hospital-service.js";

const env = process.env;
const log = HospitalApi.jsonLog;
if (!env.DB_PASSWORD) {
  log({level: "error", msg: "DB_PASSWORD is not set"});
  process.exit(1);
}

const repo = new PgRepository({
  host: env.DB_HOST || "hospital-db",
  port: Number(env.DB_PORT || 5432),
  database: env.DB_NAME || "hospital",
  user: env.DB_USER || "hospital",
  password: env.DB_PASSWORD,
});

for (let attempt = 1; ; attempt += 1) {
  try {
    await repo.migrate();
    log({level: "info", msg: "database ready", attempt: attempt});
    break;
  } catch (error) {
    if (attempt >= 30) {
      throw error;
    }
    log({level: "warn", msg: "database not ready, retrying", attempt: attempt, error: String(error.message || error)});
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

const signer = ProviderSigner.fromEnv(env.PROVIDER_PRIVATE_JWK, log);
if (!signer) {
  log({level: "warn", msg: "PROVIDER_PRIVATE_JWK not set: records, bills and donor requests stay queued"});
}
const apiHost = (env.CARERELAY_API_HOST || Outbox.API_HOST).replace(/\/$/, "");
const outbox = new Outbox({
  repo: repo,
  signer: signer,
  log: log,
  urls: {
    donors: env.DONORS_INBOX_URL || `${apiHost}/donors/api/requests/inbox`,
    record_push: `${apiHost}/registry/api/records/inbox`,
    notify: `${apiHost}/registry/api/notifications/inbox`,
    basket_add: `${apiHost}/registry/api/basket/inbox`,
  },
});
const service = new HospitalService({repo: repo, outbox: outbox});
await service.prepare();
// New days need slots: make them again every six hours.
setInterval(() => service.prepare().catch((error) => log({level: "error", msg: "slot refresh failed", error: String(error.message || error)})), 6 * 3600000).unref();
outbox.start(30000);

const api = new HospitalApi({
  doctorPins: JSON.parse(env.CARERELAY_DOCTOR_PINS || "{}"),
  repo: repo,
  outbox: outbox,
  apiHost: apiHost,
  senders: new SenderVerifier({providersUrl: env.REGISTRY_PROVIDERS_URL || `${apiHost}/registry/api/providers`}),
  verifier: new CareIdVerifier({jwksUrl: env.REGISTRY_JWKS_URL || `${apiHost}/registry/api/jwks`}),
  staffCode: env.STAFF_CODE || "",
  allowedOrigins: (env.ALLOWED_ORIGINS || HospitalApi.ORIGINS.join(",")).split(",").map((item) => item.trim()).filter(Boolean),
});
if (!env.STAFF_CODE) {
  log({level: "warn", msg: "STAFF_CODE not set: staff endpoints answer 503"});
}
const server = http.createServer((request, response) => {
  const pathname = (request.url || "").split("?", 1)[0];
  if (process.env.CARE_ENABLE_DEMO_RESET !== "1" && /\/api\/(?:demo\/(?:load|clear)|staff\/reset-demo)\/?$/i.test(pathname)) {
    response.writeHead(404, {"content-type": "application/json"});
    response.end(JSON.stringify({ok: false, reason: "Sample data reset is disabled."}));
    return;
  }
  api.handle(request, response);
});
server.headersTimeout = 10000;
server.requestTimeout = 15000;
const port = Number(env.PORT || 8080);
server.listen(port, () => log({level: "info", msg: "listening", port: port}));

function shutdown() {
  log({level: "info", msg: "shutting down"});
  outbox.stop();
  server.close(() => repo.close().finally(() => process.exit(0)));
  setTimeout(() => process.exit(0), 8000).unref();
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
