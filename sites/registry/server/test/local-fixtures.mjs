import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { RegistryData } from "../../js/registry-data.js";

const dir = mkdtempSync(join(tmpdir(), "care-fixtures-"));
const keys = Object.fromEntries(RegistryData.PROVIDERS.map(provider => {
  const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const kid = RegistryData.listing(provider).kid;
  return [provider.key, { ...publicKey.export({ format: "jwk" }), kid, alg: "ES256", use: "sig" }];
}));
process.env.CARERELAY_PUBLIC_KEYS_FILE = join(dir, "keys.json");
process.env.CARERELAY_PATIENT_PASSWORDS = JSON.stringify({
  "CR-1001": "fixture-alpha", "CR-1002": "fixture-beta",
  "CR-1003": "fixture-gamma", "CR-1004": "fixture-delta"
});
writeFileSync(process.env.CARERELAY_PUBLIC_KEYS_FILE, JSON.stringify(keys), { mode: 0o600 });
after(() => rmSync(dir, { recursive: true, force: true }));
