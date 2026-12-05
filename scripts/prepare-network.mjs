import { generateKeyPairSync, randomBytes, randomInt } from "node:crypto";
import { cp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { ClinicData } from "../sites/clinic/js/clinic-data.js";
import { HospitalData } from "../sites/hospital/js/hospital-data.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const [configFile, targetPath] = process.argv.slice(2);
if (!configFile || !targetPath) throw new Error("Usage: node scripts/prepare-network.mjs settings.json target-directory");
const target = resolve(targetPath);
const fromRoot = relative(root, target);
if (!fromRoot || (!fromRoot.startsWith(".." + sep) && !isAbsolute(fromRoot))) {
  throw new Error("Choose an output directory outside this checkout.");
}

const template = JSON.parse(await readFile(join(root, "deployment.example.json"), "utf8"));
const config = JSON.parse(await readFile(configFile, "utf8"));
const sites = Object.keys(template.sites);
function readOrigin(raw) {
  const value = new URL(raw);
  if (value.protocol !== "https:" || value.origin !== raw || value.hostname.endsWith(".invalid")) {
    throw new Error("Each origin must be a real operator-controlled HTTPS origin with no path or trailing slash.");
  }
  return value.origin;
}
const replacements = new Map([
  [template.apiOrigin, readOrigin(config.apiOrigin)],
  ...sites.map(site => [template.sites[site], readOrigin(config.sites?.[site])])
]);
if (new Set(replacements.values()).size !== replacements.size) throw new Error("Use a distinct origin for each site and the API gateway.");
await mkdir(target, { mode: 0o700 });
const excluded = new Set([".git", "node_modules", ".tools", ".vercel", ".env", "deployment-private"]);
for (const name of ["sites", "vendor"]) {
  await cp(join(root, name), join(target, name), { recursive: true, filter: path => !path.split(sep).some(part => excluded.has(part)) });
}
async function setOrigins(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) { await setOrigins(path); continue; }
    if (!/\.(?:js|mjs|json|hocon|html|md|yml)$/.test(entry.name)) continue;
    const before = await readFile(path, "utf8");
    let after = before;
    for (const [source, replacement] of replacements) after = after.replaceAll(source, replacement);
    if (before !== after) await writeFile(path, after);
  }
}
await setOrigins(join(target, "sites"));

const publicKeys = {};
const privateKeys = {};
for (const site of sites.filter(site => site !== "hub")) {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const kid = site === "registry" ? "careid-registry-2026-11" : `provider-${site}-2026-11`;
  publicKeys[site] = { ...publicKey.export({ format: "jwk" }), kid, alg: "ES256", use: "sig" };
  privateKeys[site] = { ...privateKey.export({ format: "jwk" }), kid, alg: "ES256", use: "sig" };
}
const registry = join(target, "sites/registry");
await writeFile(join(registry, "server/seed/public-keys.json"), JSON.stringify(publicKeys, null, 2) + "\n");
await writeFile(join(registry, ".well-known/jwks.json"), JSON.stringify({ keys: [publicKeys.registry] }, null, 2) + "\n");

const patientPasswords = Object.fromEntries(["CR-1001", "CR-1002", "CR-1003", "CR-1004"].map(id => [id, randomBytes(18).toString("base64url")]));
function pinsFor(people) {
  return Object.fromEntries(people.map(person => [person.id, String(randomInt(10000000, 100000000))]));
}
for (const [site,key] of Object.entries(privateKeys)) {
  const env = {
    DB_PASSWORD: randomBytes(24).toString("hex"),
    STAFF_CODE: randomBytes(18).toString("base64url"),
    CARE_ENABLE_DEMO_RESET: "0",
    [site === "registry" ? "REGISTRY_SIGNING_JWK" : "PROVIDER_PRIVATE_JWK"]: JSON.stringify(key)
  };
  if (site === "registry") {
    env.AUDIT_SALT = randomBytes(24).toString("hex");
    env.CARERELAY_PATIENT_PASSWORDS = JSON.stringify(patientPasswords);
  }
  if (site === "clinic") env.CARERELAY_DOCTOR_PINS = JSON.stringify(pinsFor(ClinicData.DOCTORS));
  if (site === "hospital") env.CARERELAY_DOCTOR_PINS = JSON.stringify(pinsFor(HospitalData.SPECIALISTS));
  const file = join(target, "sites", site, "server/.env");
  await writeFile(file, Object.entries(env).map(([name,value]) => `${name}='${value}'`).join("\n") + "\n", { mode: 0o600, flag: "wx" });
}
console.log("Prepared an operator-only network with new credentials and exact site origins.");
