# Setup journey: from zero to delivered secrets

This guide walks through setting up Clavis from an empty environment to a delivered secret. It follows the same order the components expect: key material first, then the database, then the service, then access, and finally a delivery model.

For a condensed version, see the [Quick start](../README.md#quick-start) in the README. For schemas of every request and response, use the interactive Swagger UI at `/docs` on a running instance.

## Prerequisites

- Docker (or a compatible container runtime)
- A PostgreSQL 16+ database reachable from Clavis
- `curl` and a shell

## 1. Generate key material

Clavis needs four pieces of cryptographic material: the platform root key, a separate key for encrypting stored Git credentials, and an Ed25519 token-signing key pair.

```sh
mkdir clavis-setup && cd clavis-setup

docker run --rm --user "$(id -u):$(id -g)" \
  -v "$PWD/secrets:/secrets" \
  ghcr.io/itsmunim/clavis:v0.0.15 \
  node scripts/generate-keys.mjs /secrets
```

This writes `platform-root-key`, `git-credential-encryption-key`, `token-signing-key`, and `token-public-key` into `secrets/`. Existing files are left untouched, so re-running the script is safe.

Mint a **bootstrap token** from the signing key. It expires after one hour by default and carries only the `client:manage` scope — it can enroll and rotate API clients, but cannot read secrets or touch other resources:

```sh
docker run --rm --user "$(id -u):$(id -g)" \
  -v "$PWD/secrets:/secrets" \
  -e TOKEN_SIGNING_KEY_FILE=/secrets/token-signing-key \
  -e BOOTSTRAP_TOKEN_FILE=/secrets/bootstrap-token \
  ghcr.io/itsmunim/clavis:v0.0.15 \
  node scripts/generate-bootstrap-token.mjs
```

Keep `secrets/` private and out of Git. Mount the files at runtime using your platform's secret-management mechanism.

## 2. Start PostgreSQL and run migrations

```sh
docker network create clavis

docker run -d --name clavis-db --network clavis \
  -e POSTGRES_USER=clavis \
  -e POSTGRES_PASSWORD=replace-me \
  -e POSTGRES_DB=clavis \
  -v clavis-pgdata:/var/lib/postgresql/data \
  postgres:16-alpine
```

Apply the schema:

```sh
docker run --rm --network clavis \
  --user "$(id -u):$(id -g)" \
  -v "$PWD/secrets:/run/secrets:ro" \
  -e DATABASE_HOST=clavis-db \
  -e DATABASE_USERNAME=clavis \
  -e DATABASE_PASSWORD=replace-me \
  -e DATABASE_DBNAME=clavis \
  ghcr.io/itsmunim/clavis:v0.0.15 \
  node dist/database/migrate.js up
```

## 3. Start Clavis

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
  ghcr.io/itsmunim/clavis:v0.0.15

curl -fsS http://localhost:3000/health/ready
```

`ROLE=all` runs the API and background workers in one process, which is right for getting started. Production deployments separate them — see [Production readiness](operations/production-readiness.md).

## 4. Enroll an API client

Every API request requires a Bearer token. Use the bootstrap token once to register a client for yourself:

```sh
export BASE_URL=http://localhost:3000
export BOOTSTRAP_TOKEN="$(cat secrets/bootstrap-token)"

curl -fsS "$BASE_URL/api/v1/clients" \
  -H "Authorization: Bearer $BOOTSTRAP_TOKEN" \
  -H 'Content-Type: application/json' \
  --data '{
    "name": "setup-admin",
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

Save the returned `clientId` and `clientSecret` — the secret is shown only once. Exchange them for a short-lived access token:

```sh
export CLIENT_ID="cl_..."
export CLIENT_SECRET="clsk_..."

curl -fsS "$BASE_URL/api/v1/oauth/token" \
  -u "$CLIENT_ID:$CLIENT_SECRET" \
  --data 'grant_type=client_credentials'
```

Export the returned `access_token` as `ACCESS_TOKEN`. Access tokens are short-lived EdDSA JWTs; re-exchange credentials when they expire.

> `tenants: ["*"]` grants access to every tenant. In production, list explicit tenant UUIDs and keep scopes narrow. `secret-group:read-plaintext` is privileged — it permits plaintext reads and Kubernetes Secret rendering. Single-key endpoints use the narrower `secret-group:key:read` and `secret-group:key:write` scopes, and tenant deletion requires `tenant:delete` with `?confirm=<tenant-name>` (irreversible).

## 5. Create a tenant and a secret group

```sh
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

Values are encrypted with the tenant's data-encryption key before they touch the database. At this point the secret is stored and readable over the API — the remaining step is choosing how workloads receive it.

## 6. Choose a delivery model

Clavis supports three delivery models, differing in where decryption happens. See the [delivery model table](../README.md#clavis) in the README for the status of each.

### 6a. Cluster GitOps

The default model. Encrypted documents are projected to Git; a render-only instance in the target environment decrypts and renders them before apply.

1. Create a Git destination with `POST /api/v1/git-destinations`, providing a Git provider credential, repository, and branch. Destinations are unique per provider, repository, and branch.
2. Link the tenant to the destination with `gitDestinationId`.
3. Configure the tenant and secret groups with their projection paths and file formats.
4. Test the destination (`POST /api/v1/git-destinations/:id/test`), then trigger a sync or let the outbox worker process changes.
5. In the target environment, run a render-only instance with `RUNTIME_PROFILE=decrypt-only`. It needs only `PLATFORM_ROOT_KEY_FILE` and `TOKEN_PUBLIC_KEY_FILE` — no database. The destination branch and credential must allow direct commits from Clavis (no pull-request/merge-request workflow).
6. In your deployment pipeline, fetch the committed encrypted documents and call `POST /api/v1/render/kubernetes-secret` (or `POST /api/v1/render/secret-group` for plaintext or templated non-Kubernetes output), then apply the returned manifest.

For a long-lived renderer that cannot use client credentials, mint a scoped token from the signing key:

```sh
node scripts/generate-scoped-token.mjs \
  --subject gitops-renderer \
  --scopes secret-group:read-plaintext \
  --tenants <tenant-uuid> \
  --ttl-hours 720 \
  --out secrets/renderer-token
```

Scoped tokens cannot be revoked before expiry, so prefer API clients where possible.

### 6b. Build-time injection

The projection flow is identical to cluster GitOps, but the render step runs in the application repository's CI pipeline: the job fetches the committed encrypted documents, calls `POST /api/v1/render/kubernetes-secret`, and packages the result into the deployment bundle. The render-only container can run as a step of the CI job. The building blocks (reverse-render endpoint and container image) exist; a packaged CI example is not provided yet.

### 6c. Runtime API

The application authenticates with its own API client (scopes `secret-group:read-metadata` and, if it must see values, `secret-group:read-plaintext`) and calls the central API when it needs configuration:

```sh
curl -fsS "$BASE_URL/api/v1/tenants/<tenantId>/secret-groups/<secretGroupId>/plaintext" \
  -H "Authorization: Bearer $ACCESS_TOKEN"
```

Decryption happens in the hub. There is no turnkey sidecar or init container yet; applications integrate directly with the API.

## 7. Verify and operate

- **Health:** `GET /health/ready` on API instances.
- **API exploration:** Swagger UI at `/docs`.
- **Metrics:** Prometheus-format metrics are exposed for scraping; example scrape and alert configurations live in [`docs/observability`](observability).
- **Operations:** runbooks for [Git sync failures](runbooks/git-sync-failures.md), [key rotation](runbooks/key-rotation.md), and [incidents](runbooks/incident-response.md).

## Where to go next

- [Production readiness](operations/production-readiness.md) — topology, PostgreSQL guidance, upgrades, and a go-live checklist.
- [Security review](operations/security-review.md) — current audit status and threat notes.
- README sections on [authentication](../README.md#authentication), [templates](../README.md#templates), and [key rotation](../README.md#encryption-key-rotation-without-re-encrypting-secret-payloads).
