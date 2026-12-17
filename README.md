# Clavis

Clavis is a small, opinionated, multi-tenant secret manager for Kubernetes.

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

```text
tenant + secret group
        |
        +--> PostgreSQL (authoritative encrypted store)
        |        |
        |        +--> Kubernetes Secret render
        |        +--> plaintext read (privileged)
        |
        +--> optional Git projection (encrypted documents)
                 |
                 +--> reverse render (tenant + secret group from Git)
```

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

Required:

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection URL |
| `PLATFORM_ROOT_KEY_FILE` | 32-byte platform root key, base64/hex/raw |
| `AUTH_JWT_SECRET_FILE` | HS256 signing secret |

Common optional settings:

| Variable | Default | Purpose |
| --- | --- | --- |
| `ROLE` | `all` | `all`, `api`, or `worker` |
| `PORT` | `3000` | HTTP port |
| `DATABASE_SSL` | `false` | Enable PostgreSQL TLS |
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
