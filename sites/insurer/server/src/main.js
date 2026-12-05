// Starts the Meridian Health Mutual API: connects to its own Postgres, creates and seeds
// its tables if needed, then serves /insurer/api/ on PORT (default 8080).
import http from "node:http";
import { InsurerApi } from "./app.js";
import { CareIdVerifier } from "./careid.js";
import { ProviderSigner, SenderVerifier } from "./jws.js";
import { PgRepository } from "./pg-repository.js";

const env = process.env;
if (!env.DB_PASSWORD) {
  InsurerApi.jsonLog({level: "error", msg: "DB_PASSWORD is not set"});
  process.exit(1);
}
if (!env.STAFF_CODE) {
  InsurerApi.jsonLog({level: "warn", msg: "STAFF_CODE is not set: the claims desk answers 503"});
}

const repo = new PgRepository({
  host: env.DB_HOST || "insurer-db",
  port: Number(env.DB_PORT || 5432),
  database: env.DB_NAME || "insurer",
  user: env.DB_USER || "insurer",
  password: env.DB_PASSWORD,
});

/** Wait for the database, then migrate. */
async function migrateWithRetry() {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await repo.migrate();
      InsurerApi.jsonLog({level: "info", msg: "database ready", attempt: attempt});
      return;
    } catch (error) {
      if (attempt >= 30) {
        throw error;
      }
      InsurerApi.jsonLog({level: "warn", msg: "database not ready, retrying", attempt: attempt, error: String(error.message || error)});
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
}

await migrateWithRetry();

const host = (env.CARERELAY_API_HOST || "https://api.care.example.invalid").replace(/\/$/, "");
const api = new InsurerApi({
  repo: repo,
  senders: new SenderVerifier({providersUrl: env.REGISTRY_PROVIDERS_URL || `${host}/registry/api/providers`}),
  careId: new CareIdVerifier({jwksUrl: env.REGISTRY_JWKS_URL || `${host}/registry/api/jwks`}),
  staffCode: env.STAFF_CODE || "",
  // v2: signs doc.request / notify to the registry; without it requests stay "not sent".
  signer: ProviderSigner.fromEnv(env.PROVIDER_PRIVATE_JWK, InsurerApi.jsonLog),
  registryApi: env.REGISTRY_API_URL || `${host}/registry/api`,
  allowedOrigins: env.ALLOWED_ORIGINS ? env.ALLOWED_ORIGINS.split(",").map((item) => item.trim()).filter(Boolean) : undefined,
});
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
server.listen(port, () => InsurerApi.jsonLog({level: "info", msg: "listening", port: port}));

/** Stop taking requests, finish the open ones and close the database pool. */
function shutdown() {
  InsurerApi.jsonLog({level: "info", msg: "shutting down"});
  server.close(() => repo.close().finally(() => process.exit(0)));
  setTimeout(() => process.exit(0), 8000).unref();
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
