// Starts the Alderbrook Care Registry API: connects to the registry's own Postgres,
// creates and seeds its tables if needed, loads the CareID signing key, then serves
// /registry/api/ on PORT (default 8080).
import http from "node:http";
import { RegistryApi } from "./app.js";
import { CareIdSigner } from "./careid.js";
import { PgRepository } from "./pg-repository.js";
import { Seed } from "./seed.js";

const env = process.env;
for (const name of ["DB_PASSWORD", "REGISTRY_SIGNING_JWK"]) {
  if (!env[name]) {
    RegistryApi.jsonLog({level: "error", msg: `${name} is not set`});
    process.exit(1);
  }
}

let signer;
try {
  signer = new CareIdSigner(env.REGISTRY_SIGNING_JWK);
} catch (error) {
  RegistryApi.jsonLog({level: "error", msg: "REGISTRY_SIGNING_JWK is not usable", error: error.message});
  process.exit(1);
}
// The published key (docs/public-keys.json, the site's /.well-known/jwks.json) must be
// this key's public half, or no provider could check the tokens.
const published = Seed.careIdKey();
if (!published || published.kid !== signer.publicJwk.kid || published.x !== signer.publicJwk.x || published.y !== signer.publicJwk.y) {
  RegistryApi.jsonLog({level: "error", msg: "REGISTRY_SIGNING_JWK does not match the published CareID key", kid: signer.publicJwk.kid});
  process.exit(1);
}

const repo = new PgRepository({
  host: env.DB_HOST || "db",
  port: Number(env.DB_PORT || 5432),
  database: env.DB_NAME || "registry",
  user: env.DB_USER || "registry",
  password: env.DB_PASSWORD,
});

/** Wait for the database, then migrate. */
async function migrateWithRetry() {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await repo.migrate();
      RegistryApi.jsonLog({level: "info", msg: "database ready", attempt: attempt});
      return;
    } catch (error) {
      if (attempt >= 30) {
        throw error;
      }
      RegistryApi.jsonLog({level: "warn", msg: "database not ready, retrying", attempt: attempt, error: String(error.message || error)});
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
}

await migrateWithRetry();

const api = new RegistryApi({
  repo: repo,
  signer: signer,
  auditSalt: env.AUDIT_SALT || null,
  staffCode: env.STAFF_CODE || null,
  allowedOrigins: env.ALLOWED_ORIGINS ? env.ALLOWED_ORIGINS.split(",").map((o) => o.trim()).filter(Boolean) : undefined,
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
server.listen(port, () => RegistryApi.jsonLog({level: "info", msg: "listening", port: port, kid: signer.kid}));

/** Stop taking requests, finish the open ones and close the database pool. */
function shutdown() {
  RegistryApi.jsonLog({level: "info", msg: "shutting down"});
  server.close(() => repo.close().finally(() => process.exit(0)));
  setTimeout(() => process.exit(0), 8000).unref();
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
