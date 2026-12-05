// Starts the Alderbrook Donor Circle API: connects to the circle's own Postgres, creates
// and seeds its tables if needed, then serves /donors/api/ on PORT (default 8080).
import http from "node:http";
import { CircleApi } from "./app.js";
import { ProviderSigner, SenderVerifier } from "./jws.js";
import { PgRepository } from "./pg-repository.js";

const env = process.env;
if (!env.DB_PASSWORD) {
  CircleApi.jsonLog({level: "error", msg: "DB_PASSWORD is not set"});
  process.exit(1);
}

const repo = new PgRepository({
  host: env.DB_HOST || "donors-db",
  port: Number(env.DB_PORT || 5432),
  database: env.DB_NAME || "donors",
  user: env.DB_USER || "donors",
  password: env.DB_PASSWORD,
});

/** Wait for the database, then migrate. */
async function migrateWithRetry() {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await repo.migrate();
      CircleApi.jsonLog({level: "info", msg: "database ready", attempt: attempt});
      return;
    } catch (error) {
      if (attempt >= 30) {
        throw error;
      }
      CircleApi.jsonLog({level: "warn", msg: "database not ready, retrying", attempt: attempt, error: String(error.message || error)});
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
}

await migrateWithRetry();

const api = new CircleApi({
  repo: repo,
  verifier: new SenderVerifier({providersUrl: env.REGISTRY_PROVIDERS_URL || SenderVerifier.PROVIDERS_URL}),
  signer: ProviderSigner.fromEnv(env.PROVIDER_PRIVATE_JWK, CircleApi.jsonLog),
  staffCode: env.STAFF_CODE || "",
  allowedOrigins: (env.ALLOWED_ORIGINS || "https://donors.care.example.invalid,https://hub.care.example.invalid").split(",").map((origin) => origin.trim()).filter(Boolean),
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
server.listen(port, () => CircleApi.jsonLog({level: "info", msg: "listening", port: port}));

/** Stop taking requests, finish the open ones and close the pool. */
function shutdown() {
  CircleApi.jsonLog({level: "info", msg: "shutting down"});
  server.close(() => repo.close().finally(() => process.exit(0)));
  setTimeout(() => process.exit(0), 8000).unref();
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
