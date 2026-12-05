# CareRelay

**An eleven-site prototype for patient-controlled healthcare coordination.**

A patient signs in through CareID, reads information held by participating organisations, and chooses when to share a record or submit a claim. This repository includes the patient hub, the verification registry, and separate interfaces and APIs for the participating providers.

[Explore all eleven sites and try the agent-to-agent walkthrough](https://care-relay-live-demo.vercel.app/)

## What runs where

| Component | Role |
| --- | --- |
| `sites/hub` | Browser-only patient hub |
| `sites/registry` | CareID, provider verification, patient records, sharing and claims |
| `sites/clinic`, `sites/hospital`, `sites/lab` | Independent care and diagnostics sites |
| Three pharmacy directories | Prescription handling and collection options |
| `sites/insurer`, `sites/bloodbank`, `sites/donors` | Coverage, blood inventory and donor coordination |

Each organisation has its own API and Postgres database. Providers can read only the records covered by a patient’s grant. The patient submits a claim from the registry. Provider-to-provider messages use registered signing keys and the exact organisation origins.

## Inspect the UI and run tests

Use Node.js 22. From this checkout:

```sh
node vendor/agentify-website/scripts/serve_site.mjs sites/hub --port 8080
```

Open [the local patient hub](http://127.0.0.1:8080). Before provisioning an independent network, sign-in and provider calls have only reserved example domains to target. In the hosted demo, you can step through booking, referrals, pharmacy availability, claims, blood and donor coordination, and an unverified provider request. Each walkthrough shows fictional messages, registry checks, and any required approval in the browser.

Run the browser unit tests and the registry’s isolated API suite:

```sh
node --test sites/*/tests/*.test.mjs
cd sites/registry/server
npm ci
npm test
```

## Provision your own test network

1. Copy `deployment.example.json` to an operator-owned configuration file. Give the API gateway and all eleven sites distinct HTTPS origins you control. Keep the file outside the source checkout if its domains are private.
2. Run `node scripts/prepare-network.mjs /path/to/settings.json /path/to/new-network`. Use a new directory outside the checkout. The command renders the exact origins and creates fresh CareID and provider signing keys, database passwords, staff codes, patient fixture passwords and doctor PINs.
3. From each generated `sites/<organisation>/server/` directory, run `docker compose up --build -d`. Use the per-service private network configuration from Compose. Route `/<organisation>/api/` on the API gateway to that organisation’s API container. Keep the ten databases on their internal networks. The hub has no server container.
4. Serve the generated site directories as eleven independent static sites at the configured origins. Exclude each directory’s `server/` and `tests/` subtrees from static hosting. For Vercel, the generated site’s `.vercelignore` and rewrite configuration describe the boundary. Publish the generated registry JWKS with its static site.
5. Find the generated test patient passwords in the registry server’s operator-only `.env`. For disposable sample stacks, set `CARE_ENABLE_DEMO_RESET=1` on all ten APIs to enable their fixture load and clear controls. Leave reset disabled on any retained stack.

The generated `.env` files contain secrets and belong only on the corresponding backend hosts. Use fictional records in this prototype. The public source, sample-data Vercel showcase, and any independently provisioned network have separate trust boundaries.

## Architecture notes

- [Network contract](docs/network-contract.md)
- [Patient journey and data boundaries](docs/care-v2.md)
- [Site and UI conventions](docs/ui-simplification.md)

The vendored agent runtime carries its own license notices. A project-wide license for CareRelay has yet to be selected.
