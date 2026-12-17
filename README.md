# Clavis

Opinionated, GitOps-synced, envelope-encrypted secrets manager for Kubernetes.

Clavis is the source of truth for tenants and secret groups. Each secret group
payload is encrypted with a per-write AES-256-GCM DEK; DEKs are wrapped by a
versioned, tenant-scoped KEK. KEK material is never stored in plaintext in
PostgreSQL: it is wrapped under a platform root key supplied through a mounted
secret file. Encrypted secret-group documents can be projected into Git
repositories; Git never receives plaintext values or keys.

## Status

Implemented foundation, cryptographic core, static JWT auth and the tenant/
secret-group API:

- NestJS + TypeScript service with `ROLE=all|api|worker` configuration.
- Environment validation (fail closed), structured JSON logging with mandatory
  redaction, request IDs, graceful shutdown.
- PostgreSQL/TypeORM setup with versioned migrations and separate migration
  command; transactional outbox, audit and idempotency tables in the initial
  schema.
- Health endpoints (`/health/live`, `/health/ready`) and Prometheus metrics
  (`/metrics`).
- `KeyEncryptionProvider` interface and `local-wrapped` provider (root key from
  `PLATFORM_ROOT_KEY_FILE`, KEK and DEK wrapping bound to tenant/version via
  AAD).
- `PayloadCryptoService` with AES-256-GCM, fresh DEK/nonce per write, canonical
  versioned AAD (`tenantId`, `secretGroupId`, `payloadVersion`, format version),
  envelope validation, and sanitized errors.
- Static JWT (HS256) authentication via `AUTH_JWT_SECRET_FILE`, global scope
  checks and tenant scoping (`sub`, `scopes`, `tenants` claims).
- Tenant and secret-group APIs with optimistic concurrency (`If-Match`),
  idempotent create (`Idempotency-Key`), audit records and transactional outbox
  events.
- Kubernetes Secret rendering endpoint
  (`POST /api/v1/tenants/:tenantId/secret-groups/:secretGroupId/kubernetes-secret`),
  requires `secret-group:read-plaintext` and returns JSON or YAML with
  `Cache-Control: no-store`.
- Unit tests (Vitest) and Testcontainers-backed integration tests.

Not yet implemented: KEK rotation and rewrap workers, GitLab sync and outbox
workers.

## Configuration

Copy `.env.example`, then provide a platform root key:

```sh
./scripts/generate-root-key.sh
export PLATFORM_ROOT_KEY_FILE="$PWD/secrets/platform-root-key"
export AUTH_JWT_SECRET_FILE="$PWD/secrets/auth-jwt-secret"
```

`PLATFORM_ROOT_KEY_FILE` must point to a 32-byte key encoded as base64 (44
chars), hex (64 chars), or raw bytes. `AUTH_JWT_SECRET_FILE` must point to a
trimmed UTF-8 secret of at least 32 bytes; optional `AUTH_JWT_ISSUER` and
`AUTH_JWT_AUDIENCE` are enforced when set.

Tokens are HS256 JWTs with `sub` (string), `scopes` (string array) and
`tenants` (string array, `["*"]` for all tenants). The guard runs globally;
`/health/live`, `/health/ready` and `/metrics` are public.

## Local development

```sh
pnpm install
docker compose up -d db
DATABASE_URL=postgresql://clavis:replace-me@localhost:5432/clavis \
  pnpm migration:run
PLATFORM_ROOT_KEY_FILE="$PWD/secrets/platform-root-key" \
AUTH_JWT_SECRET_FILE="$PWD/secrets/auth-jwt-secret" \
  pnpm start:dev
```

## Docker / Podman

```sh
./scripts/generate-root-key.sh
docker compose up --build
```

The image is multi-stage, runs as a non-root user, and exposes only port 3000.
With Podman on macOS, start the machine and point Testcontainers at its API
socket:

```sh
podman machine start
export DOCKER_HOST="unix://$(podman info --format '{{.Host.RemoteSocket.Path}}')"
TESTCONTAINERS_RYUK_DISABLED=true pnpm test:integration
```
The `migrate` Compose service runs migrations once before the API starts; do not
run migrations concurrently in every replica in production.

## Commands

| Command | Purpose |
| --- | --- |
| `pnpm build` | Compile production build to `dist/` |
| `pnpm typecheck` | Type-check without emitting |
| `pnpm lint` | ESLint |
| `pnpm test` | Unit tests (Vitest) |
| `pnpm test:integration` | Testcontainers-backed migration and API tests (requires Docker or Podman) |
| `pnpm migration:run` | Run migrations against `DATABASE_URL` (dev, TypeScript) |
| `pnpm migration:run:prod` | Run migrations from compiled `dist/` |
| `pnpm migration:revert` | Revert the last migration |

## Security notes

- `PLATFORM_ROOT_KEY_FILE` and `secrets/` must never be committed or baked into
  images.
- Request bodies and authorization headers are redacted from HTTP logs.
- Plaintext payloads, DEKs, KEKs and secrets must never be logged or persisted
  in plaintext.
- The `local-wrapped` provider is the only provider in v1; the interface allows
  a KMS/HSM adapter later without changing domain services.
