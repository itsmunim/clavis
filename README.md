<p align="center">
  <img src="docs/assets/logo.svg" alt="Clavis logo" width="128" height="128">
</p>

<p align="center">
  <a href="https://github.com/itsmunim/clavis/actions/workflows/ci.yml"><img src="https://github.com/itsmunim/clavis/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <img src="docs/assets/coverage.svg" alt="Coverage">
</p>

# Clavis

**Clavis** (Latin for “key”) is a lightweight, multi-tenant secret manager designed primarily for Kubernetes, but flexible enough to be used independently in any environment.

It gives applications and teams one place to manage secrets, while supporting two ways to deliver them:

- **Direct delivery:** store secrets in PostgreSQL and render them as Kubernetes Secrets when needed.
- **GitOps delivery:** project encrypted secret documents into Git, then decrypt and render them at deployment time. The GitOps renderer does not need database access.

Clavis is designed to be straightforward to operate: PostgreSQL is the source of truth, secret values are encrypted before storage, and the API and background workers can run together or scale independently.

## Why Clavis?

Clavis focuses on a few practical capabilities:

- **Group related values.** Store values such as a database username and password together as one secret group.
- **Encrypt at rest.** Secret values are encrypted with AES-256-GCM before being stored in PostgreSQL.
- **Support GitOps safely.** Git receives encrypted documents, not plaintext secrets or unwrapped encryption keys.
- **Render Kubernetes Secrets.** Produce standard Kubernetes Secret manifests directly from the database or from committed encrypted Git documents.
- **Separate access by tenant.** API clients receive explicit scopes and tenant permissions.
- **Rotate encryption keys.** Rotate tenant keys and rewrap secret-group keys asynchronously.
- **Scale independently.** Run the API and workers as separate processes, and add worker replicas as needed.

Clavis is not a general-purpose secrets platform with a large plugin ecosystem. It is an opinionated service for managing encrypted secret groups and delivering them to Kubernetes workloads.

## How Clavis compares

Clavis is an encrypted central store with optional Git projection and Kubernetes Secret rendering. It is not a Kubernetes controller, a dynamic-secrets engine, or a drop-in replacement for the tools below. The comparison focuses on where secrets live, how they reach workloads, and what each approach optimizes for.

| Approach | Model | Delivery | GitOps fit | Tenancy and keys | Best fit / trade-off |
|---|---|---|---|---|---|
| **Clavis** | Central encrypted PostgreSQL store; optional encrypted documents projected to Git. | API renders Kubernetes Secret manifests, or a database-free renderer decrypts Git documents into manifests. | Encrypted Git projection works, but a CI job, Kubernetes Job, or operator must render and apply manifests; Argo CD and Flux do not decrypt Clavis documents natively. | Built-in tenants, scoped API clients, EdDSA tokens, and tenant KEK/DEK rotation with rewrap. | Teams that want a lightweight, multi-tenant secret API plus rendered Kubernetes Secrets. It has no dynamic credentials, PKI, in-cluster controller, or runtime injection. |
| **Native Kubernetes Secrets** | Cluster-native objects stored in etcd, with optional encryption at rest depending on cluster configuration. | Workloads consume Secrets through environment variables or volumes. | Poor on its own: Secrets are commonly base64-encoded in manifests and need a separate sealing or encryption layer before Git. | Kubernetes RBAC and namespaces only; no built-in secret rotation or per-tenant key hierarchy. | Simple cluster-local configuration. It is not a cross-cluster source of truth and is easy to mishandle in Git. |
| **Sealed Secrets** | A `SealedSecret` custom resource encrypted to the controller's sealing key; the controller creates a Kubernetes Secret in-cluster. | An in-cluster controller reconciles sealed resources into Kubernetes Secrets. | Good for cluster-local GitOps: sealed ciphertext can be committed and reconciled directly by the controller. | Access is tied to Kubernetes namespaces and object identity; sealing-key lifecycle is managed separately from the secrets. No central API, tenant model, or built-in secret rotation workflow. | Simple GitOps encryption when no external secret service is desired. Less suited to centralized multi-tenant management or server-side secret delivery. |
| **External Secrets Operator (ESO)** | A Kubernetes operator that syncs secrets from external providers such as Vault or cloud secret managers. | A controller writes synced values into Kubernetes Secrets. | Neutral: Git normally holds provider references and configuration, while secret values remain in the provider. | Authentication, access control, and rotation depend on the provider. ESO is a bridge, not a secret store. | Teams already using an external secret provider that want Kubernetes-native synchronization. It adds another controller and a hard dependency on the provider. |
| **HashiCorp Vault + Vault Secrets Operator** | Dedicated secrets platform with policies and dynamic-secret and PKI capabilities; the operator can sync Vault secrets to Kubernetes. | Applications use Vault directly, or the operator materializes values as Kubernetes Secrets. | Git holds configuration and references; dynamically generated values are not committed. | Rich policy and audit model; Vault must be operated, unsealed, and made highly available. | Organizations that need dynamic credentials, leases, PKI, or centralized policy enforcement. Much broader and heavier to operate than Clavis. |
| **SOPS** | Client-side encryption of files and values in Git using KMS, PGP, or age keys. | CI/CD or a GitOps controller decrypts files into Kubernetes manifests or Secrets. | Strong file-based Git encryption. Flux can decrypt SOPS files directly; other deployment pipelines usually add a plugin or an explicit decrypt step. | Access is primarily key- and file-based through KMS, PGP, or age. No central multi-tenant API or secret-group store. | Small teams that want encrypted configuration files with minimal infrastructure. It lacks a central secret API, shared secret groups, and a rotation workflow. |
| **Secrets Store CSI Driver** | A CSI driver that projects secrets from external providers into workload volumes. | Provider plugins mount secrets as files in pods, with optional synchronization to Kubernetes Secrets. | Not Git-oriented; Git holds mount and provider configuration rather than secret values. | Authentication, policy, and rotation are handled by the provider and cluster infrastructure. The CSI driver is not a standalone store. | Workloads that need file-based mounts from an existing provider without copying secrets into manifests. Less useful for centralized authoring and delivery. |

### When another tool may fit better

- **Already standardizing on Vault or a cloud secret manager:** use Vault directly or through the Vault Secrets Operator, or use ESO or the Secrets Store CSI Driver to bridge that provider into Kubernetes.
- **Need dynamic database credentials, leases, or certificate issuance:** Vault is built for those workflows; Clavis manages static encrypted secret groups and key rotation.
- **Want the simplest cluster-local GitOps encryption:** Sealed Secrets avoids running a separate secret service, at the cost of centralized multi-tenant management.
- **Only need encrypted files in Git:** SOPS with Flux, a plugin, or a CI decrypt step may be enough and requires no secret service.
- **Only need cluster-local secrets:** native Kubernetes Secrets with encryption at rest and tight RBAC may be sufficient.

Clavis is aimed at the middle ground: a small central service with tenant-scoped encryption, encrypted Git projection, and rendered Kubernetes Secrets, without the operational scope of Vault or provider-specific controllers.

## How it works

PostgreSQL is the authoritative store. Clavis encrypts secret values before writing them to the database.

There are two delivery paths:

### 1. Direct delivery

Use the API to create or update a secret group. When a workload needs the values, Clavis reads and decrypts the group and returns a Kubernetes Secret manifest.

```mermaid
flowchart LR
  Client["Operator / CI / Service"] -->|"Plaintext over authenticated API"| API["Clavis API"]
  API -->|"Encrypt"| DB[("PostgreSQL<br/>encrypted source of truth")]
  DB -->|"Read and decrypt"| Render["Kubernetes Secret renderer"]
  Render --> Manifest["Kubernetes Secret manifest"]
  Manifest --> Apply["kubectl / deployment pipeline"]
  Apply --> K8s["Kubernetes Secret"]
  K8s --> Workload["Application workload"]
```

### 2. GitOps delivery

Link a tenant to a Git repository. Clavis projects encrypted tenant and secret-group documents to that repository.

At deployment time, a CI job, Kubernetes Job, or operator sends those documents to Clavis's reverse-render endpoint. Clavis decrypts them and returns a Kubernetes Secret manifest. This endpoint does not access PostgreSQL.

```mermaid
flowchart LR
  API["Clavis API"] --> DB[("PostgreSQL")]
  DB --> Worker["Git sync worker"]
  Worker -->|"Encrypted documents only"| Git[("Git repository")]
  Git --> Job["CI job / Kubernetes Job"]
  Job -->|"Encrypted documents"| Renderer["Clavis reverse renderer"]
  Renderer -->|"Kubernetes Secret manifest"| Apply["kubectl / deployment pipeline"]
  Apply --> K8s["Kubernetes Secret"]
  K8s --> Workload["Application workload"]
```

> **Important:** Argo CD and Flux can sync Kubernetes manifests, but they do not decrypt Clavis documents. A CI job, Kubernetes Job, or operator must call Clavis to render the manifest before applying it.

## Encryption model

Clavis uses envelope encryption:

1. A 32-byte platform root key protects tenant key-encryption keys (KEKs).
2. Each tenant KEK protects the data-encryption keys (DEKs) for that tenant's secret groups.
3. Each DEK encrypts its secret-group payload using AES-256-GCM.

The platform root key is supplied through `PLATFORM_ROOT_KEY_FILE`. It can be managed as a key file or backed by a KMS-based key integration.

Git projections contain encrypted payloads and wrapped keys. They do not contain plaintext secret values, unwrapped DEKs, or unwrapped KEKs.

## Quick start

The following starts Clavis and PostgreSQL locally using the published container image.

### 1. Generate keys

```sh
mkdir clavis-quickstart && cd clavis-quickstart

docker run --rm --user "$(id -u):$(id -g)" \
  -v "$PWD/secrets:/secrets" \
  ghcr.io/itsmunim/clavis:latest \
  node scripts/generate-keys.mjs /secrets

docker run --rm --user "$(id -u):$(id -g)" \
  -v "$PWD/secrets:/secrets" \
  -e TOKEN_SIGNING_KEY_FILE=/secrets/token-signing-key \
  -e BOOTSTRAP_TOKEN_FILE=/secrets/bootstrap-token \
  ghcr.io/itsmunim/clavis:latest \
  node scripts/generate-bootstrap-token.mjs
```

This creates the encryption and signing keys, plus a **bootstrap token** (1-hour expiry, `client:manage` scope only). Keep the `secrets/` directory private and out of Git.

### 2. Start PostgreSQL

```sh
docker network create clavis

docker run -d --name clavis-db --network clavis \
  -e POSTGRES_USER=clavis \
  -e POSTGRES_PASSWORD=replace-me \
  -e POSTGRES_DB=clavis \
  -v clavis-pgdata:/var/lib/postgresql/data \
  postgres:16-alpine
```

### 3. Run migrations

```sh
docker run --rm --network clavis \
  --user "$(id -u):$(id -g)" \
  -v "$PWD/secrets:/run/secrets:ro" \
  -e DATABASE_HOST=clavis-db \
  -e DATABASE_USERNAME=clavis \
  -e DATABASE_PASSWORD=replace-me \
  -e DATABASE_DBNAME=clavis \
  ghcr.io/itsmunim/clavis:latest \
  node dist/database/migrate.js up
```

### 4. Start Clavis

```sh
docker run -d --name clavis --network clavis -p 3000:3000 \
  --user "$(id -u):$(id -g)" \
  -v "$PWD/secrets:/run/secrets:ro" \
  -e ROLE=all \
  -e DATABASE_HOST=clavis-db \
  -e DATABASE_USERNAME=clavis \
  -e DATABASE_PASSWORD=replace-me \
  -e DATABASE_DBNAME=clavis \
  -e PLATFORM_ROOT_KEY_FILE=/run/secrets/platform-root-key \
  -e TOKEN_SIGNING_KEY_FILE=/run/secrets/token-signing-key \
  -e GIT_CREDENTIAL_ENCRYPTION_KEY_FILE=/run/secrets/git-credential-encryption-key \
  ghcr.io/itsmunim/clavis:latest

curl -fsS http://localhost:3000/health/ready
```

### 5. Register a client, then create a tenant and secret group

Every API request requires a Bearer token. The bootstrap token can only manage API clients — use it once to register a client for yourself:

```sh
export BASE_URL=http://localhost:3000
export BOOTSTRAP_TOKEN="$(cat secrets/bootstrap-token)"

curl -fsS "$BASE_URL/api/v1/clients" \
  -H "Authorization: Bearer $BOOTSTRAP_TOKEN" \
  -H 'Content-Type: application/json' \
  --data '{
    "name": "local-dev",
    "scopes": [
      "tenant:create",
      "tenant:read",
      "secret-group:create",
      "secret-group:read-metadata",
      "secret-group:read-plaintext"
    ],
    "tenants": ["*"]
  }'
```

Save the returned `clientId` and `clientSecret` (the secret is shown only once), then exchange them for a short-lived access token:

```sh
export CLIENT_ID="cl_..."
export CLIENT_SECRET="clsk_..."

curl -fsS "$BASE_URL/api/v1/oauth/token" \
  -u "$CLIENT_ID:$CLIENT_SECRET" \
  --data 'grant_type=client_credentials'
```

Export the returned `access_token` as `ACCESS_TOKEN`, then create a tenant:

```sh
export ACCESS_TOKEN="eyJ..."

curl -fsS "$BASE_URL/api/v1/tenants" \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H 'Content-Type: application/json' \
  --data '{"name":"acme"}'
```

Use the returned `tenantId` to create a secret group:

```sh
curl -fsS "$BASE_URL/api/v1/tenants/<tenantId>/secret-groups" \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H 'Content-Type: application/json' \
  --data '{
    "name": "db-creds",
    "data": {
      "username": "app",
      "password": "replace-this"
    }
  }'
```

Open **http://localhost:3000/docs** for the interactive Swagger API. In Swagger, choose **Authorize** and paste a token without the `Bearer` prefix — use the bootstrap token only for the client-management endpoints, and a client access token for everything else.

The bootstrap token expires after 1 hour by default and only grants `client:manage`; it is intended for enrolling and rotating API clients. For services, use the OAuth2 client-credentials flow described under [Authentication](#authentication).

To stop the quick-start containers:

```sh
docker rm -f clavis clavis-db
docker network rm clavis
```

## GitOps setup

To use GitOps delivery:

1. Create a Git destination with `POST /api/v1/git-destinations`.
2. Provide a Git provider credential and configure the destination repository and branch. Destinations are unique per provider, repository, and branch, so the same repository can be used on multiple branches.
3. Link a tenant to the destination using `gitDestinationId`.
4. Configure the tenant and secret groups with their desired projection paths and file formats.
5. Test the destination, then trigger a sync or let the outbox worker process changes.
6. In your deployment pipeline, fetch the committed encrypted documents and call `POST /api/v1/render/kubernetes-secret`.
7. Apply the returned manifest to the target cluster.

The default projection layout is:

```text
clusters/prod/tenants/<tenantId>/tenant.yaml
clusters/prod/tenants/<tenantId>/secret-groups/<secretGroupId>.yaml
```

The tenant document contains the wrapped tenant key versions needed to decrypt its secret groups. Secret-group documents contain encrypted payloads and wrapped DEKs.

### Database-free reverse renderer

For GitOps workloads, run a separate Clavis instance with `RUNTIME_PROFILE=decrypt-only`. This profile:

- Does not connect to PostgreSQL.
- Exposes the reverse-render endpoint, health checks, metrics, and Swagger.
- Verifies tokens using the public signing key.
- Decrypts committed Clavis documents using the platform root key.

Example:

```sh
RUNTIME_PROFILE=decrypt-only \
ROLE=api \
PLATFORM_ROOT_KEY_FILE=/run/secrets/platform-root-key \
TOKEN_PUBLIC_KEY_FILE=/run/secrets/token-public-key
```

The renderer still needs the platform root key because it must unwrap tenant keys and decrypt secret-group payloads. It does not need the database or token-signing private key.

## Authentication

Clavis provides its own OAuth2-compatible client-credentials flow. Access tokens are short-lived EdDSA (Ed25519) JWTs.

To register the first client, an operator mints a **bootstrap token** from the signing key (`./scripts/generate-bootstrap-token.mjs`, 1-hour expiry). It deliberately carries only the `client:manage` scope and no tenant access, so it can enroll or rotate clients but cannot read secrets or modify other resources.

For long-lived host-side consumers that cannot use client credentials (for example a GitOps renderer that only needs to render encrypted documents), mint a scoped token directly from the signing key:

```sh
node scripts/generate-scoped-token.mjs \
  --subject gitops-renderer \
  --scopes secret-group:read-plaintext \
  --tenants <tenant-uuid> \
  --ttl-hours 720 \
  --out secrets/renderer-token
```

Scoped tokens carry an explicit subject, scopes, tenants, and TTL. They cannot be revoked before expiry, so prefer API clients where possible and keep scopes narrow.

The setup flow is:

1. Generate the signing keys and bootstrap token.
2. Use the bootstrap token to register an API client with `POST /api/v1/clients` (provide `name`, `scopes`, and `tenants`).
3. Store the returned `clientId` and `clientSecret` securely. The secret is shown only once; `clientId` is generated by Clavis.
4. The consuming service exchanges its client ID and secret at `POST /api/v1/oauth/token`.
5. The service uses the returned access token as a Bearer token.

Example client registration:

```sh
curl -fsS "$BASE_URL/api/v1/clients" \
  -H "Authorization: Bearer $BOOTSTRAP_TOKEN" \
  -H 'Content-Type: application/json' \
  --data '{
    "name": "My service",
    "scopes": [
      "tenant:read",
      "secret-group:read-metadata",
      "secret-group:read-plaintext"
    ],
    "tenants": ["<tenant-uuid>"]
  }'
```

Exchange the client credentials for an access token:

```sh
curl -fsS "$BASE_URL/api/v1/oauth/token" \
  -u "$CLIENT_ID:$CLIENT_SECRET" \
  --data 'grant_type=client_credentials'
```

Client grants define the scopes and tenants the client can access. Use `tenants: ["*"]` only when the client is intentionally allowed to access every tenant. Otherwise, provide an explicit list of tenant UUIDs.

The `secret-group:read-plaintext` scope is privileged: it permits plaintext reads and Kubernetes Secret rendering. Keep client scopes narrow and access tokens short-lived.

## API overview

All application routes are under `/api/v1`. The full request and response schemas are available in Swagger at `/docs`.

| Area | Main operations |
| --- | --- |
| Tenants | Create, read, and update tenants |
| Secret groups | Create, list, read, update, delete, and render secret groups |
| Rendering | Render a database-backed secret group or reverse-render encrypted Git documents |
| Keys | Rotate tenant keys, list key versions, rewrap secret-group keys, and retire old keys |
| Git destinations | Configure repositories, test connections, preview changes, sync, and inspect sync status |
| Templates | Define reusable JSON/YAML Handlebars output templates |
| API clients | Register, rotate, disable, and delete machine clients |
| OAuth | Exchange client credentials for access tokens |

Useful endpoints:

```text
POST /api/v1/tenants
POST /api/v1/tenants/:tenantId/secret-groups
GET  /api/v1/tenants/:tenantId/secret-groups
GET  /api/v1/tenants/:tenantId/secret-groups/:secretGroupId/plaintext
POST /api/v1/tenants/:tenantId/secret-groups/:secretGroupId/kubernetes-secret
POST /api/v1/render/kubernetes-secret

POST /api/v1/tenants/:tenantId/keys/rotate
POST /api/v1/tenants/:tenantId/rewrap

POST /api/v1/git-destinations
POST /api/v1/git-destinations/:destinationId/test
POST /api/v1/git-destinations/:destinationId/sync

POST /api/v1/clients
POST /api/v1/oauth/token
```

### Templates

Clavis supports reusable Handlebars templates for customizing rendered JSON or YAML output. Register each template with `format: "json"` or `format: "yaml"`; the format is immutable and deterministically selects the parser used for both template content validation and rendered output (there is no JSON/YAML fallback). Content and rendered output must parse as an object in the declared format. For Git projections the tenant/group `syncFileExtension` must match the template format.

Canonical Clavis document kinds (`EncryptedTenant`, `EncryptedSecretGroup`, `EncryptedSecretGroupTombstone`) keep strict field validation; any other kind is accepted as a custom output document. The Git projection template context includes the usual fields plus `tenantDocument` (tenant projections) and `secretGroupDocument` (secret-group projections); use the `json` helper to embed a canonical document verbatim, for example:

```yaml
apiVersion: example.io/v1
kind: ChoreonSG
spec:
  secretManager: {{json secretGroupDocument}}
```

In JSON templates, put a space before the closing brace after a helper call (`{{json secretGroupDocument}} }`) to avoid `}}}` being parsed as an unescaped close.

Set `outputTemplate` on a tenant or secret group to select a template. Use `skipTemplating=true` on supported read requests to retrieve the canonical response instead.

### Key rotation

Tenant key rotation creates and activates a new KEK version. Rewrap jobs then update the wrapped DEKs to use the new key version. Rewrapping does not require re-encrypting the secret payloads.

An old key version can only be retired when no secret group references it and the required Git projections have completed.

## Runtime and scaling

Clavis is distributed as one container image with three runtime roles:

| Role | Responsibility |
| --- | --- |
| `all` | Runs the API and background workers in one process. Convenient for local use and small deployments. |
| `api` | Serves HTTP requests. |
| `worker` | Processes asynchronous key rewrap jobs and Git sync outbox events. |

For a production deployment, run one or more API instances and one or more worker instances against the same PostgreSQL database.

Workers coordinate through PostgreSQL. They safely claim work from the outbox, and destination-level locking prevents concurrent workers from writing conflicting updates to the same repository destination. Changes for one destination are batched within a configurable window (`GIT_SYNC_BATCH_WINDOW_SECONDS`, minimum 30 seconds, default 30) and committed together in a single Git commit to avoid provider throttling. The outbox coalesces rapid changes to the same secret group or tenant so bursts collapse into one projection.

Git sync requires a configured `GIT_CREDENTIAL_ENCRYPTION_KEY_FILE`, a working Git destination, and a tenant linked to that destination. Key rewrap jobs do not depend on Git destinations.

## Configuration

Clavis accepts either `DATABASE_URL` or the individual PostgreSQL settings. `DATABASE_URL` takes precedence when both are set.

| Variable | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | One database configuration | PostgreSQL connection URL |
| `DATABASE_HOST` | One database configuration | PostgreSQL hostname |
| `DATABASE_PORT` | No | PostgreSQL port; default `5432` |
| `DATABASE_USERNAME` | One database configuration | PostgreSQL username |
| `DATABASE_PASSWORD` | One database configuration | PostgreSQL password |
| `DATABASE_DBNAME` | One database configuration | PostgreSQL database name |
| `PLATFORM_ROOT_KEY_FILE` | Yes | File containing the 32-byte platform root key |
| `TOKEN_SIGNING_KEY_FILE` | API / all roles | Ed25519 private signing key |
| `TOKEN_PUBLIC_KEY_FILE` | Decrypt-only | Ed25519 public key used to verify tokens |
| `GIT_CREDENTIAL_ENCRYPTION_KEY_FILE` | Git destinations | 32-byte key used to encrypt stored Git credentials |
| `ROLE` | No | `all`, `api`, or `worker`; default `all` |
| `RUNTIME_PROFILE` | No | `full` or `decrypt-only`; default `full` |
| `PORT` | No | HTTP port; default `3000` |
| `CLIENT_ACCESS_TOKEN_TTL_SECONDS` | No | Access-token lifetime; default `900` seconds |
| `DATABASE_SSL` | No | Enable TLS for the PostgreSQL connection; default `false` |
| `LOG_LEVEL` | No | Logging level; default `info` |

See `.env.example` for additional tuning options, including database pool sizing, rate limiting, and worker polling.

Never commit key files or include them in container images. Mount them at runtime using your platform's secret-management mechanism.

## Deployment and transport security

Clavis does not terminate TLS itself. Put it behind an HTTPS reverse proxy, ingress, or load balancer, or use a service mesh that provides workload mTLS.

Transport security and Clavis authorization solve different problems:

- TLS or mTLS protects traffic between services.
- JWT scopes and tenant allowlists control what an authenticated client can access.

Use both. Restrict network access to the API, keep worker instances off public ingress, and treat plaintext-read permissions as highly privileged.

Container images are published to GitHub Container Registry:

```sh
docker pull ghcr.io/itsmunim/clavis:latest
```

Releases are created through **Actions → CI → Run workflow** in this repository. Select the semantic-version increment (`patch`, `minor`, or `major`).

## Local development

Requirements: Node.js, pnpm, and Docker.

```sh
./scripts/generate-root-key.sh
docker compose up -d db

DATABASE_URL=postgresql://clavis:replace-me@localhost:5432/clavis \
  pnpm migration:run

PLATFORM_ROOT_KEY_FILE="$PWD/secrets/platform-root-key" \
TOKEN_SIGNING_KEY_FILE="$PWD/secrets/token-signing-key" \
GIT_CREDENTIAL_ENCRYPTION_KEY_FILE="$PWD/secrets/git-credential-encryption-key" \
  pnpm start:dev
```

Open **http://localhost:3000/docs** to explore the API.

To run the whole stack in containers instead (PostgreSQL, key/operator-token
generation, migrations, and the API), use `docker compose up --build`. Any keys
missing from `./secrets` are generated automatically; existing files are left
untouched. On a rootful Docker host, export `CLAVIS_UID=$(id -u)` and
`CLAVIS_GID=$(id -g)` so the generated files are owned by your user (on Docker
Desktop and Podman machines this happens automatically).

Common commands:

| Command | Purpose |
| --- | --- |
| `pnpm build` | Build the production application |
| `pnpm typecheck` | Run TypeScript checks |
| `pnpm lint` | Run ESLint |
| `pnpm test` | Run unit tests |
| `pnpm test:integration` | Run integration tests |
| `pnpm test:coverage` | Run tests and generate coverage |
| `pnpm migration:run` | Apply database migrations |
| `pnpm migration:revert` | Revert the latest migration |
| `pnpm migration:generate` | Generate a migration from entity changes |
| `pnpm load:smoke` | Run the read-only HTTP load smoke test |

## Security notes

- Keep the platform root key, signing keys, and Git credential key outside source control and container images.
- Use TLS for all network traffic and restrict access to Clavis.
- Grant each API client only the scopes and tenant access it needs.
- Treat `secret-group:read-plaintext` as highly privileged.
- Plaintext and token responses are sent with no-cache headers; plaintext reads are audited.
- API client secrets are shown once and stored by Clavis as scrypt hashes.
- Bootstrap tokens carry only the `client:manage` scope, no tenant access, and expire after one hour by default (`BOOTSTRAP_TOKEN_TTL_HOURS`).
- Git credentials are encrypted with a separate key and are never returned by the API.
- Deleting a Git projection does not erase older encrypted copies from Git history, forks, clones, or caches.

## Current security checks

Last recorded audit: **20 December 2026**.

| Check | Result |
| --- | --- |
| Production dependency audit | No reported issues |
| Full dependency audit | No reported issues |
| Lint, typecheck, and build | Passed |
| Test suite | 139 tests passed |
| Line coverage | 73.0% |

---

Clavis is built around a simple idea: **manage secrets centrally, keep stored and Git-projected values encrypted, and deliver standard Kubernetes Secrets where workloads need them.**
