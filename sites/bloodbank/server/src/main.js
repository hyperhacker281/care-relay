// Starts the Alderbrook Blood Centre API: connects to the centre's own Postgres, creates
// and seeds its tables if needed, then serves /bloodbank/api/ on PORT (default 8080).
import http from "node:http";
import { CentreApi } from "./app.js";
import { PgRepository } from "./pg-repository.js";

const env = process.env;
if (!env.DB_PASSWORD) {
  CentreApi.jsonLog({level: "error", msg: "DB_PASSWORD is not set"});
  process.exit(1);
}

if (!env.STAFF_CODE) {
  CentreApi.jsonLog({level: "warn", msg: "STAFF_CODE is not set: staff calls answer 503"});
}

const repo = new PgRepository({
  host: env.DB_HOST || "db",
  port: Number(env.DB_PORT || 5432),
  database: env.DB_NAME || "bloodbank",
  user: env.DB_USER || "bloodbank",
  password: env.DB_PASSWORD,
});

/**
 * Wait for the database, then migrate. The database container may start later.
 */
async function migrateWithRetry() {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await repo.migrate();
      CentreApi.jsonLog({level: "info", msg: "database ready", attempt: attempt});
      return;
    } catch (error) {
      if (attempt >= 30) {
        throw error;
      }
      CentreApi.jsonLog({level: "warn", msg: "database not ready, retrying", attempt: attempt, error: String(error.message || error)});
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
}

await migrateWithRetry();

const api = new CentreApi({
  repo: repo,
  allowedOrigin: env.ALLOWED_ORIGIN || "https://carerelay-bloodbank.vercel.app",
  staffCode: env.STAFF_CODE || "",
});
const server = http.createServer(api.handle);
server.headersTimeout = 10000;
server.requestTimeout = 15000;
const port = Number(env.PORT || 8080);
server.listen(port, () => CentreApi.jsonLog({level: "info", msg: "listening", port: port}));

/**
 * Stop taking requests, finish the open ones and close the database pool.
 */
function shutdown() {
  CentreApi.jsonLog({level: "info", msg: "shutting down"});
  server.close(() => repo.close().finally(() => process.exit(0)));
  setTimeout(() => process.exit(0), 8000).unref();
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
