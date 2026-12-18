<p align="center">
  <img src="docs/assets/logo.svg" alt="Clavis logo" width="128" height="128">
</p>

<p align="center">
  <a href="https://github.com/itsmunim/clavis/actions/workflows/ci.yml"><img src="https://github.com/itsmunim/clavis/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <img src="docs/assets/coverage.svg" alt="Coverage">
</p>

# Clavis

**Clavis** is Latin for *key*. Clavis is a small, opinionated, multi-tenant
secret manager for Kubernetes.

- Secret groups are encrypted in PostgreSQL.
- Tenants and secret groups can be projected to Git as encrypted documents.
- Secret groups can be rendered as Kubernetes Secrets from PostgreSQL.
- The same Git documents can be reverse-rendered into a Kubernetes Secret
  without database access.
- One process can run as `ROLE=all`, `ROLE=api`, or `ROLE=worker`.

The security model is deliberately simple: one 32-byte platform root key wraps
tenant KEKs, tenant KEKs wrap per-secret-group DEKs, and DEKs encrypt payloads
with AES-256-GCM. A future KMS adapter can replace the root-key provider without
changing the API.

## Core flow

Clavis has one authoritative encrypted store (PostgreSQL) and two delivery
modes for Kubernetes Secrets:

- **Without GitOps (direct):** render the Kubernetes Secret from PostgreSQL.
- **With GitOps:** project encrypted documents to Git, then reverse-render those
  committed documents without database access.

### Normal operation: direct and GitOps delivery

```mermaid
flowchart LR
  Operator["Operator / CI"] -->|"POST or PUT secret group<br/>plaintext + JWT"| API["Clavis API"]
  API -->|"AES-256-GCM envelope encryption"| DB[("PostgreSQL<br/>authoritative encrypted store<br/>encrypted payloads + wrapped keys + audit")]
  API -->|"transactional outbox event"| Outbox[("Outbox")]

  subgraph Direct["Without GitOps: direct delivery"]
    DB --> DirectRender["DB-backed render<br/>POST .../secret-groups/:id/kubernetes-secret"]
    DirectRender -->|"Kubernetes Secret manifest<br/>JSON or YAML"| DirectApply["kubectl / CD job"]
  end

  subgraph GitOps["With GitOps: encrypted projection"]
    Outbox --> Worker["Git sync worker"]
    Worker -->|"EncryptedTenant + EncryptedSecretGroup<br/>wrapped keys + ciphertext only"| Git[("Git repository")]
    Git -->|"committed tenant.yaml + secret-group.yaml"| ReverseRender["Reverse render<br/>POST /render/kubernetes-secret<br/>no database lookup"]
    ReverseRender -->|"Kubernetes Secret manifest<br/>JSON or YAML"| GitOpsApply["GitOps / CI apply"]
  end

  DirectApply --> K8sSecret["Kubernetes Secret"]
  GitOpsApply --> K8sSecret
  K8sSecret --> Workload["Workload pod<br/>env or volume mount"]
```

### Reverse flow from committed GitOps files

```mermaid
flowchart TB
  subgraph GitFiles["Git repository (committed by Clavis)"]
    TenantDoc["EncryptedTenant<br/>tenant metadata + wrapped KEK versions"]
    GroupDoc["EncryptedSecretGroup<br/>wrapped DEK + nonce + ciphertext + auth tag"]
  end

  TenantDoc --> Fetch["CI job / Kubernetes Job / operator<br/>fetches committed files"]
  GroupDoc --> Fetch
  Fetch -->|"POST /api/v1/render/kubernetes-secret<br/>tenant + secretGroup + name + namespace"| Render["Clavis reverse renderer<br/>JWT + PLATFORM_ROOT_KEY_FILE"]
  Render -->|"validate tenant/group, KEK version,<br/>unwrap DEK, decrypt payload"| Manifest["Kubernetes Secret manifest<br/>JSON or YAML"]
  Manifest --> Apply["kubectl / GitOps / CI apply"]
  Apply --> Secret["Kubernetes Secret"]
  Secret --> Workload["Workload pod<br/>env or volume mount"]
```

The reverse-render endpoint does not read PostgreSQL. A GitOps controller such
as Argo CD or Flux syncs Kubernetes manifests but does not decrypt Clavis
documents itself, so a CI job, Kubernetes Job, or operator must call Clavis to
produce the Secret manifest before it is applied.

A privileged `GET /tenants/:tenantId/secret-groups/:secretGroupId/plaintext`
endpoint is also available for direct plaintext reads from PostgreSQL; it is
omitted above to keep the diagrams focused on Kubernetes Secret delivery.

## Status

Implemented:

- Tenant and secret-group CRUD with optimistic concurrency (`If-Match`) and
  idempotent create.
- AES-256-GCM envelope encryption with `PLATFORM_ROOT_KEY_FILE`.
- Static HS256 JWT auth with `sub`, `scopes`, and `tenants` claims.
- Plaintext secret-group read and Kubernetes Secret rendering.
- Reverse rendering from Git `EncryptedTenant` + `EncryptedSecretGroup`
  documents.
- Key rotation, asynchronous rewrap jobs, key listing, and retirement.
- Tenant Git destinations (GitLab first; GitHub also supported), encrypted
  destination credentials, preview/dry-run/test/sync/status APIs, and a
  PostgreSQL-outbox-driven sync worker.
- Tenant and secret-group Git projections under a tenant-owned path.
- Transactional outbox, audit records, health endpoints, Prometheus metrics,
  and per-process rate limiting.
- Swagger UI at `/docs` and OpenAPI JSON at `/docs-json`.

Not included in this release: OIDC, Vault Transit, external KMS/HSM, and
Git-to-database import. Those are future extensions.

## Configuration

Copy `.env.example`, then generate the local secrets:

```sh
mkdir -p secrets
./scripts/generate-root-key.sh
export PLATFORM_ROOT_KEY_FILE="$PWD/secrets/platform-root-key"
export AUTH_JWT_SECRET_FILE="$PWD/secrets/auth-jwt-secret"
export GIT_CREDENTIAL_ENCRYPTION_KEY_FILE="$PWD/secrets/git-credential-encryption-key"
```

Required database configuration is either:

- `DATABASE_URL`, or
- `DATABASE_HOST`, `DATABASE_USERNAME`, `DATABASE_PASSWORD`, and
  `DATABASE_DBNAME`.

`DATABASE_URL` takes precedence when both forms are present.

| Variable | Default | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | unset | PostgreSQL connection URL; alternative to discrete vars |
| `DATABASE_HOST` | unset | PostgreSQL host when not using `DATABASE_URL` |
| `DATABASE_PORT` | `5432` | PostgreSQL port |
| `DATABASE_USERNAME` | unset | PostgreSQL user |
| `DATABASE_PASSWORD` | unset | PostgreSQL password |
| `DATABASE_DBNAME` | unset | PostgreSQL database |
| `DATABASE_SSL` | `false` | Enable PostgreSQL TLS |
| `PLATFORM_ROOT_KEY_FILE` | required | 32-byte platform root key, base64/hex/raw |
| `AUTH_JWT_SECRET_FILE` | required | HS256 signing secret |

Common optional settings:

| Variable | Default | Purpose |
| --- | --- | --- |
| `ROLE` | `all` | `all`, `api`, or `worker` |
| `PORT` | `3000` | HTTP port |
| `DATABASE_POOL_MAX` | `20` | PostgreSQL pool size per process |
| `GIT_CREDENTIAL_ENCRYPTION_KEY_FILE` | unset | 32-byte key for Git credentials; required to create destinations |
| `RATE_LIMIT_ENABLED` | `true` | Per-process fixed-window limit |
| `OUTBOX_POLL_INTERVAL_MS` | `1000` | Git sync worker poll interval |
| `LOG_LEVEL` | `info` | `fatal` … `trace`, or `silent` |

The root key and Git credential key must never be committed or baked into
images.

## Local development

```sh
docker compose up -d postgres
DATABASE_URL=postgresql://clavis:replace-me@localhost:5432/clavis \
  pnpm migration:run
PLATFORM_ROOT_KEY_FILE="$PWD/secrets/platform-root-key" \
AUTH_JWT_SECRET_FILE="$PWD/secrets/auth-jwt-secret" \
GIT_CREDENTIAL_ENCRYPTION_KEY_FILE="$PWD/secrets/git-credential-encryption-key" \
  pnpm start:dev
```

Open `http://localhost:3000/docs` to try the API.

## Run the published image

Images are built and pushed to GitHub Container Registry by the CI workflow in
this repository:

```sh
docker pull ghcr.io/itsmunim/clavis:latest
```

If the package is private, make it public once under the repository's package
settings on GitHub, or authenticate with `docker login ghcr.io`.

### Releases

Releases are created from the single CI workflow:

1. Open **Actions → CI → Run workflow**.
2. Select `main` and choose `patch`, `minor`, or `major`.
3. The workflow reads the latest GitHub release tag, calculates the next
   semantic version, pushes the image, and creates the GitHub release.

The image is tagged with the full version, major/minor, major, and `latest`, for
example `1.2.3`, `1.2`, `1`, and `latest`. The GitHub release tag is `v1.2.3`.
The workflow does not run `git push --tags`; the release tag is created through
the GitHub Releases API. The next release starts from the latest GitHub release,
not from `package.json`.

Generate the three key files once:

```sh
mkdir -p secrets
./scripts/generate-root-key.sh
```

The examples below run as the host user so the container can read the mounted
key files. They use the discrete PostgreSQL variables; replace
`DATABASE_URL=...` instead if you prefer a connection URL.

### One API and three workers on the same database

```sh
docker network create clavis 2>/dev/null || true

docker run -d --name clavis-db --network clavis \
  -e POSTGRES_USER=clavis \
  -e POSTGRES_PASSWORD=replace-me \
  -e POSTGRES_DB=clavis \
  -v clavis-pgdata:/var/lib/postgresql/data \
  postgres:16-alpine

docker run --rm --network clavis \
  --user "$(id -u):$(id -g)" \
  -v "$PWD/secrets:/run/secrets:ro" \
  -e DATABASE_HOST=clavis-db \
  -e DATABASE_USERNAME=clavis \
  -e DATABASE_PASSWORD=replace-me \
  -e DATABASE_DBNAME=clavis \
  ghcr.io/itsmunim/clavis:latest \
  node dist/database/migrate.js up

docker run -d --name clavis-api --network clavis -p 3000:3000 \
  --user "$(id -u):$(id -g)" \
  -v "$PWD/secrets:/run/secrets:ro" \
  -e ROLE=api \
  -e DATABASE_HOST=clavis-db \
  -e DATABASE_USERNAME=clavis \
  -e DATABASE_PASSWORD=replace-me \
  -e DATABASE_DBNAME=clavis \
  -e PLATFORM_ROOT_KEY_FILE=/run/secrets/platform-root-key \
  -e AUTH_JWT_SECRET_FILE=/run/secrets/auth-jwt-secret \
  -e GIT_CREDENTIAL_ENCRYPTION_KEY_FILE=/run/secrets/git-credential-encryption-key \
  ghcr.io/itsmunim/clavis:latest

for i in 1 2 3; do
  docker run -d --name "clavis-worker-$i" --network clavis \
    --user "$(id -u):$(id -g)" \
    -v "$PWD/secrets:/run/secrets:ro" \
    -e ROLE=worker \
    -e DATABASE_HOST=clavis-db \
    -e DATABASE_USERNAME=clavis \
    -e DATABASE_PASSWORD=replace-me \
    -e DATABASE_DBNAME=clavis \
    -e PLATFORM_ROOT_KEY_FILE=/run/secrets/platform-root-key \
    -e AUTH_JWT_SECRET_FILE=/run/secrets/auth-jwt-secret \
    -e GIT_CREDENTIAL_ENCRYPTION_KEY_FILE=/run/secrets/git-credential-encryption-key \
    -e WORKER_CONCURRENCY=10 \
    -e OUTBOX_POLL_INTERVAL_MS=500 \
    ghcr.io/itsmunim/clavis:latest
done
```

All four service containers point at the same PostgreSQL database. Tenant Git
destinations and `syncLocation` values are stored in that database, so every
worker claims from the same outbox and projects to the same configured Git
locations. Scale workers horizontally by adding more `ROLE=worker` containers.

## Authentication

Tokens are HS256 JWTs signed with `AUTH_JWT_SECRET_FILE`:

```json
{
  "sub": "operator-1",
  "scopes": ["tenant:create", "secret-group:create", "secret-group:read-plaintext"],
  "tenants": ["*"]
}
```

The guard runs globally. `/health/live`, `/health/ready`, and `/metrics` are
public. Tenant access is checked in addition to scopes.

## API overview

All routes are under `/api/v1` except health and metrics.

```text
POST   /tenants
GET    /tenants/:tenantId
PATCH  /tenants/:tenantId

POST   /tenants/:tenantId/secret-groups
GET    /tenants/:tenantId/secret-groups
GET    /tenants/:tenantId/secret-groups/:secretGroupId
PUT    /tenants/:tenantId/secret-groups/:secretGroupId
PATCH  /tenants/:tenantId/secret-groups/:secretGroupId/metadata
DELETE /tenants/:tenantId/secret-groups/:secretGroupId
GET    /tenants/:tenantId/secret-groups/:secretGroupId/plaintext
POST   /tenants/:tenantId/secret-groups/:secretGroupId/kubernetes-secret
POST   /render/kubernetes-secret

POST   /tenants/:tenantId/keys/rotate
GET    /tenants/:tenantId/keys
POST   /tenants/:tenantId/keys/:version/retire
POST   /tenants/:tenantId/rewrap
GET    /tenants/:tenantId/rewrap/:jobId

POST   /tenants/:tenantId/git-destinations
GET    /tenants/:tenantId/git-destinations
GET    /tenants/:tenantId/git-destinations/:destinationId
PATCH  /tenants/:tenantId/git-destinations/:destinationId
DELETE /tenants/:tenantId/git-destinations/:destinationId
POST   /tenants/:tenantId/git-destinations/:destinationId/test
POST   /tenants/:tenantId/git-destinations/:destinationId/preview
POST   /tenants/:tenantId/git-destinations/:destinationId/dry-run
POST   /tenants/:tenantId/git-destinations/:destinationId/sync
GET    /tenants/:tenantId/git-destinations/:destinationId/sync-status
```

The full request/response schema is available in Swagger at `/docs`.

## Git projection

Each tenant owns a Git destination (repository, branch, credentials, base path).
The tenant owns a `syncLocation` directory; each secret group owns a
`syncLocation` relative to that tenant directory.

```text
<basePath>/<tenant.syncLocation>/tenant.yaml
<basePath>/<tenant.syncLocation>/<secretGroup.syncLocation>.yaml
```

Defaults:

```text
clusters/prod/tenants/<tenantId>/tenant.yaml
clusters/prod/tenants/<tenantId>/secret-groups/<secretGroupId>.yaml
```

`EncryptedTenant` documents include the wrapped KEK versions required for
reverse rendering. `EncryptedSecretGroup` documents contain wrapped DEKs,
nonces, ciphertext, and authentication tags only. Plaintext, DEKs, KEKs, and Git
credentials are never written to Git.

Git sync uses the PostgreSQL outbox. The worker coalesces superseded events,
reads the latest database state, compares remote content before writing, retries
transient provider errors with backoff, and projects deletions as tombstones by
default.

## Reverse rendering

```http
POST /api/v1/render/kubernetes-secret
Authorization: Bearer <jwt with secret-group:read-plaintext>
Content-Type: application/json

{
  "tenant": { "...": "EncryptedTenant from Git" },
  "secretGroup": { "...": "EncryptedSecretGroup from Git" },
  "name": "db-creds",
  "namespace": "default",
  "format": "json"
}
```

The endpoint validates that the group belongs to the tenant, the tenant and
group are active, the referenced KEK version is present, and the payload
decrypts with `PLATFORM_ROOT_KEY_FILE`. It does not use the database.

## Key rotation

```text
POST /tenants/:tenantId/keys/rotate
GET  /tenants/:tenantId/keys
POST /tenants/:tenantId/keys/:version/retire
POST /tenants/:tenantId/rewrap
GET  /tenants/:tenantId/rewrap/:jobId
```

Rotation creates and activates a new KEK version. Rewrap is asynchronous and
rewraps DEKs without changing payload ciphertext or payload versions. Retirement
requires `{"confirm":true}` and is blocked while any secret group still
references the version.

## Commands

| Command | Purpose |
| --- | --- |
| `pnpm build` | Compile production build |
| `pnpm typecheck` | Type-check |
| `pnpm lint` | ESLint |
| `pnpm test` | Unit tests |
| `pnpm test:integration` | Testcontainers integration tests |
| `pnpm test:coverage` | Unit + integration tests, local coverage report, and badge update |
| `pnpm coverage:badge` | Regenerate `docs/assets/coverage.svg` from `coverage/coverage-summary.json` |
| `pnpm migration:run` | Run migrations |
| `pnpm load:smoke` | Read-only HTTP load smoke |

## Security notes

- Keep `secrets/` out of Git and container images.
- Use TLS at the ingress.
- Treat `secret-group:read-plaintext` as a highly privileged scope.
- Plaintext responses use `Cache-Control: no-store` and are audited.
- Git destination credentials are encrypted with a separate key and are never
  returned by the API.
- Old ciphertext may remain in Git history, forks, caches, and clones even after
  a file is deleted.
