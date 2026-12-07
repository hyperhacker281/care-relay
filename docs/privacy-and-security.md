# Privacy and security notes

CareRelay is source for a fictional, multi-organisation prototype. It is not a clinical
system, a compliance package, or a production deployment. The organisations, patients,
clinicians, identifiers, prices and activity in the seeds are synthetic. Do not put real
patient data or real credentials into it.

## Trust boundaries

| Boundary | Intended protection | Important limit |
| --- | --- | --- |
| Static site to public provider API | Same-origin API paths, origin allow-lists, validation, body and rate limits in the native servers | Public availability and organisation facts are intended to be public; the static host is not the API's security boundary |
| Patient hub to private provider records | Short-lived ES256 CareID tokens, audience/issuer/expiry/scope checks and patient/dependant checks | Review token storage, guardianship and deployment configuration before any real use |
| Provider to provider messages | ES256 JWS over the exact JSON body, provider keys and registry verification | Delivery, revocation, replay resistance, key rotation and failure handling need a deployment-specific review |
| Browser to an AI provider | The original runtime uses visitor-supplied provider settings and explicit partner consent UI | A model provider can receive prompts and tool data; credentials are not a server-side vault. The portfolio `demo` branch removes this runtime entirely |
| Public browser action bridges | Read-only public facts may allow every origin; write-capable relationships use caller-origin restrictions | Cross-origin policy is not authentication. Each handler and registry check still needs review |
| API to Postgres | Separate Compose services, internal network, SCRAM and no published database port | Local Compose isolation is not a complete production network or secrets design |

Native API code lives below `sites/*/server/`. Static Vercel site configurations exclude
`server/` and tests; root automatic deployment is disabled. The separately prepared `demo`
branch contains only static, local-data demo assets and no native server.

## Data and credential handling

- `.env`, `.env.*`, `.vercel/`, local tooling and local audit output are git-ignored.
  `.env.example` files contain names, non-secret defaults and blank placeholders only.
- Never commit `PROVIDER_PRIVATE_JWK`, `REGISTRY_SIGNING_JWK`, database passwords, staff
  codes, AI-provider keys or deployment tokens. Public JWKs under `docs/public-keys.json`
  are verification keys, not private signing keys.
- Browser demo storage is local to the browser profile. Clearing site data or using Reset
  in the portfolio demo removes its synthetic changes; it does not reset another service.
- Logs and analytics were not audited as a complete deployed system. Disable third-party
  telemetry and outbound agent connections when evaluating sensitive scenarios.
- The generated runtime is vendored third-party code. Its presence is not an assertion that
  every browser runtime path or external provider integration was security-tested here.

## Release audit

The release was checked for private-key material, JWT-like values, generic credentials,
absolute workstation paths, private lab hostnames and deployment/account details. Two
browser storage properties named `KEY` were renamed to avoid generic-key scanner false
positives. A synthetic JWT-shaped value in a hub test was replaced with an opaque test
string. There is no claim that pattern scanning proves the absence of every secret.

The hosted demo is checked with outbound browser requests blocked. Its core interactions
must not require an AI key, a remote provider, a live CareRelay API or a private network.

## Before any non-demonstration use

Obtain an independent security and privacy assessment; define consent and retention;
implement strong user and staff identity; protect and rotate keys; test authorization and
replay cases; establish audit, backup, incident and deletion procedures; and complete all
legal, clinical-safety and accessibility reviews relevant to the deployment. No HIPAA,
GDPR, production-readiness or medical-safety certification is asserted by this repository.
