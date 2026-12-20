<p align="center">
  <img src="docs/assets/logo.svg" alt="Clavis logo" width="128" height="128">
</p>

<p align="center">
  <a href="https://github.com/itsmunim/clavis/actions/workflows/ci.yml"><img src="https://github.com/itsmunim/clavis/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <img src="docs/assets/coverage.svg" alt="Coverage">
</p>

# Clavis

**Clavis** is Latin for _key_. Clavis is a small, opinionated, multi-tenant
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

## Table of contents

- [Overview](#overview)
- [Features](#features)
- [Quick start](#quick-start)
- [Configuration](#configuration)
- [Authentication](#authentication)
- [API](#api)
  - [Templates](#templates)
  - [Git projection](#git-projection)
  - [Reverse rendering](#reverse-rendering)
  - [Key rotation](#key-rotation)
- [Architecture](#architecture)
- [Deployment](#deployment)
- [Development](#development)
- [Security](#security)
  - [Security audit](#security-audit)
  - [Security notes](#security-notes)

## Overview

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
  API -->|"outbox event in same transaction<br/>only when a Git destination is linked"| Outbox[("Outbox")]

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
flowchart LR
  Git["Committed GitOps files<br/>EncryptedTenant + EncryptedSecretGroup"] -->|"CI job / Kubernetes Job / operator<br/>fetch and call POST /api/v1/render/kubernetes-secret"| Render["Clavis reverse renderer<br/>JWT + PLATFORM_ROOT_KEY_FILE<br/>no database lookup"]
  Render -->|"validate + decrypt<br/>Kubernetes Secret manifest"| Apply["kubectl / GitOps / CI apply"]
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

## Features

Implemented:

- Tenant and secret-group CRUD with optimistic concurrency (`If-Match`) and
  idempotent create.
- AES-256-GCM envelope encryption with `PLATFORM_ROOT_KEY_FILE`.
- Static HS256 JWT auth with `sub`, `scopes`, and `tenants` claims.
- Plaintext secret-group read and Kubernetes Secret rendering.
- Reverse rendering from Git `EncryptedTenant` + `EncryptedSecretGroup`
  documents.
- Key rotation, asynchronous rewrap jobs, key listing, and retirement.
- Git destinations as top-level repository constructs (GitLab first; GitHub
  also supported), tenant-to-destination links, encrypted destination
  credentials, preview/dry-run/test/sync/status APIs, and a
  PostgreSQL-outbox-driven sync worker.
- Tenant and secret-group Git projections under a tenant-owned path.
- Transactional outbox, audit records, health endpoints, Prometheus metrics,
  and per-process rate limiting.
- Swagger UI at `/docs` and OpenAPI JSON at `/docs-json`.

Not included in this release: OIDC, Vault Transit, external KMS/HSM, and
Git-to-database import. Those are future extensions.

## Quick start

```sh
./scripts/generate-root-key.sh
docker compose up -d postgres
DATABASE_URL=postgresql://clavis:replace-me@localhost:5432/clavis \
  pnpm migration:run
# After changing entities:
DATABASE_URL=postgresql://clavis:replace-me@localhost:5432/clavis \
  pnpm migration:generate
PLATFORM_ROOT_KEY_FILE="$PWD/secrets/platform-root-key" \
AUTH_JWT_SECRET_FILE="$PWD/secrets/auth-jwt-secret" \
GIT_CREDENTIAL_ENCRYPTION_KEY_FILE="$PWD/secrets/git-credential-encryption-key" \
  pnpm start:dev
```

Open `http://localhost:3000/docs` to try the API.

### Try the API with Swagger

1. Copy the local token from `secrets/auth-jwt-token`:

   ```sh
   cat secrets/auth-jwt-token
   # macOS: pbcopy < secrets/auth-jwt-token
   ```

2. Open `http://localhost:3000/docs`, choose **Authorize**, and paste the JWT.
   Do not include the `Bearer` prefix; Swagger adds it.
3. Call `POST /api/v1/tenants` with a body such as:

   ```json
   { "name": "acme" }
   ```

4. Use the returned `tenantId` to create a secret group:

   ```json
   {
     "name": "db-creds",
     "data": { "username": "app", "password": "new-s3cr3t" }
   }
   ```

To exercise Git projection, first create a destination at
`POST /api/v1/git-destinations`, then create or update a tenant with
`gitDestinationId`, and use `POST /api/v1/git-destinations/:id/sync`.

Swagger persists the authorization in the browser after a page reload. For a
curl check, use:

```sh
curl -sS http://localhost:3000/api/v1/tenants \
  -H "Authorization: Bearer $(cat secrets/auth-jwt-token)"
```

## Configuration

Copy `.env.example`, then generate the local secrets and Swagger token:

```sh
./scripts/generate-root-key.sh
export PLATFORM_ROOT_KEY_FILE="$PWD/secrets/platform-root-key"
export AUTH_JWT_SECRET_FILE="$PWD/secrets/auth-jwt-secret"
export GIT_CREDENTIAL_ENCRYPTION_KEY_FILE="$PWD/secrets/git-credential-encryption-key"
```

The script writes a local JWT to `secrets/auth-jwt-token`. It has all local
development scopes and access to every tenant (`tenants: ["*"]`), expires in 30
days by default, and is for local use only. Rerun the script to refresh it. Set
`AUTH_JWT_TOKEN_TTL_DAYS` to change the lifetime.

Required database configuration is either:

- `DATABASE_URL`, or
- `DATABASE_HOST`, `DATABASE_USERNAME`, `DATABASE_PASSWORD`, and
  `DATABASE_DBNAME`.

`DATABASE_URL` takes precedence when both forms are present.

| Variable                 | Default  | Purpose                                                 |
| ------------------------ | -------- | ------------------------------------------------------- |
| `DATABASE_URL`           | unset    | PostgreSQL connection URL; alternative to discrete vars |
| `DATABASE_HOST`          | unset    | PostgreSQL host when not using `DATABASE_URL`           |
| `DATABASE_PORT`          | `5432`   | PostgreSQL port                                         |
| `DATABASE_USERNAME`      | unset    | PostgreSQL user                                         |
| `DATABASE_PASSWORD`      | unset    | PostgreSQL password                                     |
| `DATABASE_DBNAME`        | unset    | PostgreSQL database                                     |
| `DATABASE_SSL`           | `false`  | Enable PostgreSQL TLS                                   |
| `PLATFORM_ROOT_KEY_FILE` | required | 32-byte platform root key, base64/hex/raw               |
| `AUTH_JWT_SECRET_FILE`   | required | HS256 signing secret                                    |

Common optional settings:

| Variable                 | Default  | Purpose                                                 |
| ------------------------ | -------- | ------------------------------------------------------- |
| `DATABASE_URL`           | unset    | PostgreSQL connection URL; alternative to discrete vars |
| `DATABASE_HOST`          | unset    | PostgreSQL host when not using `DATABASE_URL`           |
| `DATABASE_PORT`          | `5432`   | PostgreSQL port                                         |
| `DATABASE_USERNAME`      | unset    | PostgreSQL user                                         |
| `DATABASE_PASSWORD`      | unset    | PostgreSQL password                                     |
| `DATABASE_DBNAME`        | unset    | PostgreSQL database                                     |
| `DATABASE_SSL`           | `false`  | Enable PostgreSQL TLS                                   |
| `PLATFORM_ROOT_KEY_FILE` | required | 32-byte platform root key, base64/hex/raw               |
| `AUTH_JWT_SECRET_FILE`   | required | HS256 signing secret                                    |

Common optional settings:

| Variable                             | Default | Purpose                                                          |
| ------------------------------------ | ------- | ---------------------------------------------------------------- |
| `ROLE`                               | `all`   | `all`, `api`, or `worker`                                        |
| `RUNTIME_PROFILE`                    | `full`  | `full`, or `decrypt-only` for a DB-less reverse renderer          |
| `PORT`                               | `3000`  | HTTP port                                                        |
| `DATABASE_POOL_MAX`                  | `20`    | PostgreSQL pool size per process                                 |
| `GIT_CREDENTIAL_ENCRYPTION_KEY_FILE` | unset   | 32-byte key for Git credentials; required to create destinations |
| `RATE_LIMIT_ENABLED`                 | `true`  | Per-process fixed-window limit                                   |
| `OUTBOX_POLL_INTERVAL_MS`            | `1000`  | Git sync worker poll interval                                    |
| `LOG_LEVEL`                          | `info`  | `fatal` … `trace`, or `silent`                                   |

The root key and Git credential key must never be committed or baked into
images.

### Decrypt-only profile

Set `RUNTIME_PROFILE=decrypt-only` to run a DB-less reverse-render sidecar. It
exposes only reverse rendering, health, metrics, and Swagger. PostgreSQL
configuration is ignored, no database connection is opened, and DB-backed routes
are unavailable.

```sh
RUNTIME_PROFILE=decrypt-only \
ROLE=api \
PLATFORM_ROOT_KEY_FILE="$PWD/secrets/platform-root-key" \
AUTH_JWT_SECRET_FILE="$PWD/secrets/auth-jwt-secret" \
pnpm start:dev
```

This mode is useful for GitOps consumers that only need to turn committed
`EncryptedTenant` and `EncryptedSecretGroup` documents into Kubernetes Secrets.

## Authentication

Tokens are HS256 JWTs signed with `AUTH_JWT_SECRET_FILE`:

```json
{
  "sub": "operator-1",
  "scopes": [
    "tenant:create",
    "secret-group:create",
    "secret-group:read-plaintext"
  ],
  "tenants": ["*"]
}
```

The guard runs globally. `/health/live`, `/health/ready`, and `/metrics` are
public. Tenant access is checked in addition to scopes.

### Supported scopes

The complete `scopes` list supported by the JWT guard is:

| Scope                         | Grants                                            |
| ----------------------------- | ------------------------------------------------- |
| `tenant:create`               | Create tenants                                    |
| `tenant:read`                 | Read tenant metadata and list tenant key versions |
| `tenant:update`               | Update tenant metadata and status                 |
| `secret-group:create`         | Create secret groups                              |
| `secret-group:read-metadata`  | Read/list secret-group metadata                   |
| `secret-group:update`         | Update, re-encrypt, or restore secret groups      |
| `secret-group:delete`         | Delete secret groups                              |
| `secret-group:read-plaintext` | Read plaintext and render Kubernetes Secrets      |
| `tenant-key:rotate`           | Rotate a tenant's active KEK version              |
| `tenant-key:rewrap`           | Start and monitor asynchronous rewrap jobs        |
| `tenant-key:retire`           | Retire an old KEK version                         |
| `git-destination:manage`      | Create, update, test, and run Git destinations    |
| `template:manage`             | Create, update, and delete reusable templates     |
| `audit:read`                  | Reserved for audit-event read access              |

Use `tenants: ["*"]` for every tenant, or list specific tenant UUIDs to
restrict access to those tenants only.

## API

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

POST   /git-destinations
GET    /git-destinations
GET    /git-destinations/:destinationId
PATCH  /git-destinations/:destinationId
DELETE /git-destinations/:destinationId
POST   /git-destinations/:destinationId/test
POST   /git-destinations/:destinationId/preview
POST   /git-destinations/:destinationId/dry-run
POST   /git-destinations/:destinationId/sync
GET    /git-destinations/:destinationId/sync-status

POST   /templates
GET    /templates
GET    /templates/:name
PATCH  /templates/:name
DELETE /templates/:name
```

The full request/response schema is available in Swagger at `/docs`.

### Templates

Templates are reusable Handlebars JSON definitions. Template content must parse
as JSON, and substituted output must also parse as JSON. The API then serializes
the result as JSON or YAML according to the tenant/group `syncFileExtension`.

```sh
curl -fsS "$BASE_URL/api/v1/templates" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  --data '{
    "name": "tenant-k8s",
    "content": "{\"kind\":\"Secret\",\"metadata\":{\"name\":\"{{metadata.name}}\"}}"
  }'
```

Reference a template with `outputTemplate: "tenant-k8s"` on a tenant or secret
group. Set `skipTemplating: true` to use the canonical encrypted response.
`GET /tenants/:tenantId?skipTemplating=true` and
`GET .../secret-groups/:secretGroupId?skipTemplating=true` override this for one
request only.

### Git projection

A Git destination is a repository-level construct identified by
`provider + repositoryOwnerOrGroup + repositoryName`. Tenants reference one by
`gitDestinationId`; that link can be set when creating a tenant or later by
updating the tenant. A destination can be deleted only while no tenant links to
it. The tenant owns a `syncLocation` directory; each secret group owns a
`syncLocation` relative to that tenant directory.

```text
<basePath>/<tenant.syncLocation>/tenant.yaml
<basePath>/<tenant.syncLocation>/<secretGroup.syncLocation>.yaml
```

Defaults:

```text
<basePath>/<tenant.syncLocation>/<tenant.fileName or tenant>.<tenant.syncFileExtension>
<basePath>/<tenant.syncLocation>/<secretGroup.syncLocation>[/<secretGroup.fileName>].<secretGroup.syncFileExtension>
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

Register reusable Handlebars JSON templates with `POST /api/v1/templates`. Set
`outputTemplate` on a tenant or secret group to use a named template. Templates
are JSON with Handlebars substitutions and are rendered as JSON or YAML based on
`syncFileExtension`. Set `skipTemplating=true` on a tenant/group to use the
canonical encrypted format. Use `GET ...?skipTemplating=true` as a runtime-only
override to inspect the canonical response.

### Reverse rendering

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
decrypts with `PLATFORM_ROOT_KEY_FILE`. It does not use the database. For a
DB-less sidecar that serves only this endpoint, use
`RUNTIME_PROFILE=decrypt-only`.

Optionally pass `outputTemplate` to customize the JSON/YAML manifest. The
template uses the same scalar substitution as Git projections and exposes
`metadata.name`, `metadata.namespace`, `type`, `data.<key>` (base64),
`plaintext.<key>`, `tenant.<field>`, and `secretGroup.<field>`. The rendered
result must parse as a JSON or YAML object. For example:

```yaml
apiVersion: v1
kind: Secret
metadata:
  name: {{metadata.name}}
  namespace: {{metadata.namespace}}
  labels:
    app: {{tenant.name}}
type: {{type}}
data:
  username: {{data.username}}
  password: {{data.password}}
```

### Key rotation

```text
POST /tenants/:tenantId/keys/rotate
GET  /tenants/:tenantId/keys
POST /tenants/:tenantId/keys/:version/retire
POST /tenants/:tenantId/rewrap
GET  /tenants/:tenantId/rewrap/:jobId
```

Rotation creates and activates a new KEK version. Rewrap is asynchronous and
rewraps DEKs without changing payload ciphertext or payload versions. Retained
soft-deleted secret groups are rewrapped without changing their deletion state
or republishing an active Git document. Retirement requires `{"confirm":true}`
and is blocked while any secret group still references the version, including
retained deleted rows, or while unfinished Git outbox events remain for secret
groups or tenant key rotations. Rewrap job responses include `gitProjection`
counts so database completion can be distinguished from successful Git
delivery.

## Architecture

Clavis ships as one image with three runtime roles:

- **`ROLE=api`:** serves the HTTP API and runs no background loops. It handles
  authentication, validation, envelope encryption, idempotency, audit, and
  PostgreSQL writes. Outbox rows are inserted in the same database transaction
  as the tenant, secret-group, key, or destination change that caused them.
- **`ROLE=worker`:** runs the background loops: the key-rotation/rewrap worker
  and the Git sync worker. It is deployed without public ingress; health and
  metrics remain available internally.
- **`ROLE=all`:** runs the API and both background loops in one process, which
  is convenient for local development or a single-node deployment.

### Git sync worker and outbox model

1. The API writes tenant, secret-group, key-rotation, and rewrap changes to
   PostgreSQL and inserts a Git sync outbox event in the same transaction.
   Outbox events are only inserted when the tenant has a linked Git
   destination with status `ACTIVE` or `ERROR`; writes and audit records still
   happen when no destination exists.
2. A worker claims a bounded batch (`OUTBOX_BATCH_SIZE`) using
   `FOR UPDATE SKIP LOCKED`, marks each row `PROCESSING`, increments `attempts`,
   and takes a 60-second lease. Expired `PROCESSING` leases can be reclaimed by
   another worker.
3. The worker completes superseded events for the same aggregate without
   syncing and resolves the tenant's linked active/error destination.
4. Each destination is serialized with a PostgreSQL advisory lock. Under that
   lock the worker re-reads the authoritative tenant/group state and renders
   the encrypted `EncryptedTenant`/`EncryptedSecretGroup` documents, then reads
   the remote file, compares content hashes, writes through the Git provider
   API, and retries conflict responses with a fresh remote revision.
5. Transient failures are reset to `PENDING` with exponential backoff until
   `OUTBOX_MAX_ATTEMPTS`, after which the event becomes `DEAD`. Destination
   failures set `status=ERROR` and record `lastErrorCode`.

Rewrap-generated secret-group events depend on the tenant key-rotation event.
The Git worker does not publish rewrapped group documents until the tenant
document containing both key versions has completed. Key retirement is also
blocked while tenant key-rotation or secret-group Git projections are
unfinished.

Linking a tenant to a Git destination enqueues an initial backfill for the
tenant document and all active or retained deleted secret groups. A manual
`/sync` request enqueues the same set for tenants linked to that destination. Multiple workers can run
safely against the same database because batch claims use `SKIP LOCKED` and
destination writes use advisory locks.

**Worker prerequisite:** configure `GIT_CREDENTIAL_ENCRYPTION_KEY_FILE`, create
a Git destination with a provider access token, link it to the tenant, and test
the connection before starting or scaling `ROLE=worker` replicas for Git sync.
If no destination is linked, no Git outbox events are created and the Git sync
loop has nothing to do. The worker role also processes async key-rewrap jobs,
which are independent of Git destinations.

## Deployment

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

All four service containers point at the same PostgreSQL database. Git
destinations, tenant destination links, and `syncLocation` values are stored in
that database, so every worker claims from the same outbox and projects to the
same configured Git locations. Scale workers horizontally by adding more
`ROLE=worker` containers.

Start worker replicas after creating and testing a Git destination and linking
it to at least one tenant with a valid provider credential. Without a linked
destination, no Git outbox events are created; workers then only have async
key-rewrap work (if any).

## Development

| Command                   | Purpose                                                                                         |
| ------------------------- | ----------------------------------------------------------------------------------------------- |
| `pnpm build`              | Compile production build                                                                        |
| `pnpm typecheck`          | Type-check                                                                                      |
| `pnpm lint`               | ESLint                                                                                          |
| `pnpm test`               | Unit tests                                                                                      |
| `pnpm test:integration`   | Testcontainers integration tests                                                                |
| `pnpm test:coverage`      | Unit + integration tests, local coverage report, and badge update                               |
| `pnpm coverage:badge`     | Regenerate `docs/assets/coverage.svg` from `coverage/coverage-summary.json`                     |
| `pnpm migration:run`      | Run migrations                                                                                  |
| `pnpm migration:revert`   | Revert the last migration                                                                       |
| `pnpm migration:generate` | Generate a date-named migration from entity changes against the target database via TypeORM CLI |
| `pnpm load:smoke`         | Read-only HTTP load smoke                                                                       |

## Security

### Security audit

Audit date: 2026-12-19. Security audit result: **0 high, medium, or critical
issues**.

| Check                               | Result                                                             |
| ----------------------------------- | ------------------------------------------------------------------ |
| `pnpm audit --prod`                 | 0 issues across 181 production dependencies                        |
| `pnpm audit --audit-level moderate` | 0 issues across 697 total dependencies, including dev and optional |
| `pnpm lint`                         | Pass                                                               |
| `pnpm typecheck`                    | Pass                                                               |
| `pnpm build`                        | Pass                                                               |
| `pnpm test:coverage`                | 86 tests passing, 72.2% line coverage                              |

I pinned `minimatch` to `11.0.13` to clear a dev-only low advisory.

### Security notes

- Keep `secrets/` out of Git and container images.
- Use TLS at the ingress.
- Treat `secret-group:read-plaintext` as a highly privileged scope.
- Plaintext responses use `Cache-Control: no-store` and are audited.
- Git destination credentials are encrypted with a separate key and are never
  returned by the API.
- Old ciphertext may remain in Git history, forks, caches, and clones even after
  a file is deleted.
