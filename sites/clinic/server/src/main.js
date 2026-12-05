// Starts the Willow Street Family Clinic API: connects to the clinic's own Postgres,
// creates and seeds its tables, starts the outbox that retries signed prescriptions,
// lab orders, records and bills for the patient's claim basket (never claims to the insurer), then serves /clinic/api/ on PORT (default 8080).
import http from "node:http";
import { ClinicApi } from "./app.js";
import { CareIdVerifier } from "./careid.js";
import { ProviderSigner, SenderVerifier } from "./jws.js";
import { Outbox } from "./outbox.js";
import { PgRepository } from "./pg-repository.js";

const env = process.env;
const log = ClinicApi.jsonLog;
if (!env.DB_PASSWORD) {
  log({level: "error", msg: "DB_PASSWORD is not set"});
  process.exit(1);
}

const repo = new PgRepository({
  host: env.DB_HOST || "clinic-db",
  port: Number(env.DB_PORT || 5432),
  database: env.DB_NAME || "clinic",
  user: env.DB_USER || "clinic",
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
  log({level: "warn", msg: "PROVIDER_PRIVATE_JWK not set: prescriptions, lab orders, records and bills stay queued"});
}
const apiHost = (env.CARERELAY_API_HOST || Outbox.API_HOST).replace(/\/$/, "");
const outbox = new Outbox({repo: repo, signer: signer, log: log, provider: "clinic"});
outbox.start(30000);

const api = new ClinicApi({
  repo: repo,
  outbox: outbox,
  apiHost: apiHost,
  senders: new SenderVerifier({providersUrl: env.REGISTRY_PROVIDERS_URL || `${apiHost}/registry/api/providers`}),
  verifier: new CareIdVerifier({jwksUrl: env.REGISTRY_JWKS_URL || `${apiHost}/registry/api/jwks`}),
  staffCode: env.STAFF_CODE || "",
  allowedOrigins: (env.ALLOWED_ORIGINS || ClinicApi.ORIGINS.join(",")).split(",").map((item) => item.trim()).filter(Boolean),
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
