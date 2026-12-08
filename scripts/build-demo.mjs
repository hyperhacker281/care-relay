// Build the single-domain CareRelay portfolio demo.
//
// The source keeps eleven independent sites, each with its own visual language and its
// own local sample data. This script assembles them under one static origin:
//
//   /                 the network map and relay walkthrough
//   /hub/             the patient hub
//   /registry/        the trust registry
//   /hospital/ …      the nine provider sites
//
// It copies only browser files (never server/, tests/ or .env files), rewrites the
// original cross-site hostnames to local paths, points the hub at an in-browser sample
// API, and switches every provider store to its local sample data. No backend is built
// or deployed.
import { cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const DIST = path.join(ROOT, "dist");
const SITES_DIR = path.join(ROOT, "sites");
const LANDING = path.join(ROOT, "demo", "landing");
const STATIC = path.join(ROOT, "demo", "static");

/** Every site, keyed by its folder name. */
const SITES = [
  "hub",
  "registry",
  "hospital",
  "clinic",
  "bloodbank",
  "donors",
  "pharmacy-linden",
  "pharmacy-harbour",
  "pharmacy-oakfield",
  "lab",
  "insurer",
];

/** File names never copied into the browser build. */
const SKIP = new Set(["server", "tests", "node_modules", ".vercel", "vercel.json"]);

/** Extensions whose text is rewritten. */
const TEXT = new Set([".html", ".css", ".js", ".mjs", ".json", ".hocon", ".svg", ".md", ".txt"]);

/** Original hostname → local path. */
const HOSTS = {
  "https://carerelay-hub.vercel.app": "/hub",
  "https://carerelay-registry.vercel.app": "/registry",
  "https://carerelay-hospital.vercel.app": "/hospital",
  "https://carerelay-clinic.vercel.app": "/clinic",
  "https://carerelay-bloodbank.vercel.app": "/bloodbank",
  "https://carerelay-donors.vercel.app": "/donors",
  "https://carerelay-pharmacy-linden.vercel.app": "/pharmacy-linden",
  "https://carerelay-pharmacy-harbour.vercel.app": "/pharmacy-harbour",
  "https://carerelay-pharmacy-oakfield.vercel.app": "/pharmacy-oakfield",
  "https://carerelay-lab.vercel.app": "/lab",
  "https://carerelay-insurer.vercel.app": "/insurer",
  "https://care-relay-demo-vert.vercel.app": "/",
};

/**
 * Rewrite the original absolute hosts to paths on this origin.
 *
 * :param text: A text file.
 * :return: The rewritten text.
 */
function rewriteHosts(text) {
  let out = text;
  for (const [host, local] of Object.entries(HOSTS)) {
    out = out.split(host).join(local);
  }
  // The provider APIs were placeholders in the source; the demo serves them from the
  // browser, so the same-origin path is all that is needed.
  out = out.split("https://api.carerelay.example").join("");
  return out;
}

/**
 * Point one provider store at its bundled sample data.
 *
 * Every provider site already ships a complete local store and a Live store that probes
 * its same-origin API. The demo has no provider APIs, so the probe is turned off: the
 * page uses the sample store immediately instead of waiting for a timeout and showing a
 * "live data unavailable" notice.
 *
 * :param text: A provider store module.
 * :return: The module with canUse() returning false.
 */
function useLocalStore(text) {
  return text.replace(
    /static canUse\(\) \{\n[\s\S]*?\n {2}\}/,
    "static canUse() {\n    // Portfolio demo: always use the bundled sample data.\n    return false;\n  }",
  );
}

/**
 * Add the demo runtime to a page before its own modules run, and the way back to the map.
 *
 * :param html: The page.
 * :param key: The site key.
 * :return: The page with the demo scripts.
 */
function addDemoChrome(html, key) {
  let out = html;
  if (!out.includes("/_demo/demo-api.js")) {
    // A classic script in <head> runs before the page's deferred module scripts, so the
    // sample API is in place before any store or the hub asks for it.
    out = out.replace(/<head([^>]*)>/i, `<head$1>\n  <script src="/_demo/demo-api.js"></script>`);
    out = out.replace(/<\/head>/i, `  <link rel="stylesheet" href="/_demo/demo-chrome.css">\n</head>`);
  }
  if (key !== "hub" && !out.includes("/_demo/ribbon.js")) {
    out = out.replace(/<\/body>/i, `  <script src="/_demo/ribbon.js" defer></script>\n</body>`);
  }
  return out;
}

/**
 * The hub's source points at the public placeholder host. The demo answers the same
 * paths from the browser instead.
 *
 * :param text: A hub module.
 * :param file: Its base name, for choosing the patch.
 * :return: The patched module.
 */
function patchHub(text, file) {
  if (file === "hub-data.js") {
    return text
      .replace(/static API_HOST = "[^"]*";/, 'static API_HOST = "";')
      .replace(/static PROVIDERS_URL = "[^"]*";/, 'static PROVIDERS_URL = "/registry/api/providers";');
  }
  if (file === "careid-client.js") {
    return text.replace(/static DEFAULT_API = "[^"]*";/, 'static DEFAULT_API = "/registry/api";');
  }
  return text;
}

/**
 * Copy one site, rewriting text as it goes.
 *
 * :param key: The site folder.
 */
async function copySite(key) {
  const from = path.join(SITES_DIR, key);
  const to = path.join(DIST, key);
  await cp(from, to, {
    recursive: true,
    filter: (source) => {
      const name = path.basename(source);
      if (SKIP.has(name)) return false;
      if (name.startsWith(".env")) return false;
      if (name.endsWith(".log")) return false;
      return true;
    },
  });

  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
        continue;
      }
      if (!TEXT.has(path.extname(entry.name))) continue;
      let text = await readFile(full, "utf8");
      text = rewriteHosts(text);
      if (entry.name.endsWith(".html")) {
        text = addDemoChrome(text, key);
      }
      if (entry.name.endsWith("-store.js") && text.includes("static canUse()")) {
        text = useLocalStore(text);
      }
      if (key === "hub" && full.includes(`${path.sep}js${path.sep}`)) {
        text = patchHub(text, entry.name);
      }
      // Use the runtime's built-in deterministic browser model, not an external AI
      // provider. All page tabs and their own buttons work without a model as well.
      if (key === "hub" && entry.name === "agent-manifest.json") {
        const manifest = JSON.parse(text);
        manifest.llm_router = {base_url: "browser://mock", mock: true, byok_router: "browser://mock"};
        manifest.deployment = {...manifest.deployment, browser_mock: true, direct_byok: false};
        text = `${JSON.stringify(manifest, null, 2)}\n`;
      }
      if (key === "hub" && entry.name === "carerelay_patient_hub.network.json") {
        const network = JSON.parse(text);
        if (network.llm_config) network.llm_config.model_name = "mock-1";
        text = `${JSON.stringify(network, null, 2)}\n`;
      }
      // The registry builds provider links dynamically rather than as literal hosts.
      if (key === "registry" && entry.name === "registry-data.js") {
        text = text.replace('const origin = `https://carerelay-${provider.key}.vercel.app`;', 'const origin = `/${provider.key}`;');
      }
      await writeFile(full, text);
    }
  };
  await walk(to);
}

/**
 * Build dist/.
 */
async function main() {
  await rm(DIST, { recursive: true, force: true });
  await mkdir(DIST, { recursive: true });

  // The landing page and shared demo assets.
  await cp(LANDING, DIST, { recursive: true });
  await cp(STATIC, path.join(DIST, "_demo"), { recursive: true });

  for (const key of SITES) {
    if (!existsSync(path.join(SITES_DIR, key, "index.html"))) {
      throw new Error(`Missing site: ${key}`);
    }
    await copySite(key);
  }

  // Vercel reads vercel.json from the repository root; the demo branch's file is the
  // deployment config. Write a tiny marker so a local check can tell a built tree apart.
  const files = await readdir(DIST);
  await writeFile(path.join(DIST, ".demo-build"), `${new Date().toISOString()}\n`);
  console.log(`Built ${files.length - 1} top-level entries into dist/`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
