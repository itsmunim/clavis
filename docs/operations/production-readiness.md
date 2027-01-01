# Production readiness

This document describes what a production deployment of Clavis requires, what the project ships today, and what you must provide yourself. Read it alongside the [setup journey](../setup-journey.md) and the runbooks in [`docs/runbooks`](../runbooks).

## What ships today

| Capability | Status |
| --- | --- |
| Multi-arch container image (`ghcr.io/itsmunim/clavis`, pinned version tags) | Shipped |
| Docker Compose stack for local evaluation | Shipped |
| Prometheus scrape/alert configuration and Grafana dashboard | Shipped as examples in [`docs/observability`](../observability) |
| Runbooks (Git sync failures, key rotation, incidents) | Shipped |
| Packaged Helm chart or Kubernetes manifests | **Not shipped yet** — deploy with your own manifests or chart |
| Backup/DR automation, HA automation | **Not shipped** — use your platform's managed PostgreSQL and deployment tooling |

## Deployment topology

Clavis is one image with three roles (`ROLE`): `all`, `api`, and `worker`.

For production:

- Run **two or more API replicas** behind your ingress/load balancer for availability.
- Run **one or more worker replicas** for outbox processing, Git sync, and key rewrap. Workers coordinate through PostgreSQL and use destination-level locking, so replicas are safe; keep at least two so a rolling update does not stall Git delivery.
- Run **render-only instances** (`RUNTIME_PROFILE=decrypt-only`, `ROLE=api`) at each delivery destination. They need no database and only the platform root key plus the token public key.
- Git destinations require a branch and credential that allow **direct commits/pushes from Clavis**; pull-request/merge-request sync workflows are not supported.

### Decrypt-only limitations

Decrypt-only instances are stateless: they do not query PostgreSQL and only verify the signed tenant/secret-group documents and their embedded status.

- During a network partition or Git provider outage, or while outbox/sync/deletion jobs are pending, the Git projection can be stale and decrypt-only may serve outdated documents.
- Removing documents from the current branch stops new fetches, but previously fetched documents, caches, and Git history remain decryptable with the platform root key.
- Renders in decrypt-only mode are not audited and token revocation is limited to JWT expiry.
- When immediate revocation, deletion visibility, or strict freshness is required, call the database-backed API directly: it verifies tenant/group existence and status on every request and returns 404 after deletion.

Hard deletion of tenants and secret groups removes rows and current-branch Git documents, but backups/PITR and Git history retain older encrypted copies until they expire; rotate the platform root key if complete cryptographic revocation is required.
- Keep worker instances off public ingress.

## PostgreSQL guidance

PostgreSQL is the source of truth; treat it as the most critical dependency.

- **Version:** PostgreSQL 16 or newer.
- **Managed service preferred.** Use a managed Postgres with automated backups and point-in-time recovery. If self-hosting, schedule base backups plus WAL archiving and test restores.
- **TLS:** set `DATABASE_SSL=true` when the database is not on the same private network.
- **Connection pooling:** `DATABASE_POOL_MAX` (default 20) applies per instance. Size it against your database's `max_connections` across all API + worker replicas.
- **Migrations:** run `node dist/database/migrate.js up` as a deployment step before starting new API/worker versions. Run it once per release, not per replica.
- **Backups contain encrypted values only** — plaintext secrets are never stored — but backups still include wrapped keys, so protect backup storage with the same rigor as the database.

## Kubernetes deployment guidance

Until a chart ships, a manifest set must include, at minimum:

- **Keys as volumes, never env vars or images.** `PLATFORM_ROOT_KEY_FILE`, `TOKEN_SIGNING_KEY_FILE`, and `GIT_CREDENTIAL_ENCRYPTION_KEY_FILE` should come from a secret store mounted as files.
- **Probes:** readiness on `/health/ready`; liveness on the same endpoint for API roles.
- **Resource requests and limits** on every replica; workers doing Git sync benefit from modest CPU but should not be starved during batch commits.
- **Anti-affinity or topology spread** across API replicas and worker replicas.
- **A dedicated Service and NetworkPolicy** so only the ingress and in-cluster callers reach the API.
- **Security context:** run as a non-root user; the image supports an arbitrary UID/GID.

## Upgrades and versioning

- Pull **explicit version tags** (`ghcr.io/itsmunim/clavis:vX.Y.Z`), never `latest`. The release workflow pins documented references automatically.
- Clavis is pre-1.0: minor and patch releases may change configuration or APIs. Read the release notes before upgrading.
- Upgrade order: migrate the database, then roll API replicas, then workers. Decrypt-only renderers only need the platform root key and public signing key, so they can be updated independently of the hub.
- Roll back by redeploying the previous image tag. Database migrations are not automatically reversible; check the release notes before rolling back across a migration.

## Key management

- The **platform root key** unlocks everything: store it in a KMS-backed secret store or equivalent, mount it at runtime, and never commit or image-bake it. KMS-integrated key providers inside Clavis are not available yet.
- To rotate the platform root key, mount the next key at `PLATFORM_ROOT_KEY_FILE_NEW` on the API, workers, and render-only instances, configure that path and restart the processes so both keys are loaded, then call `POST /api/v1/platform/root-key/rotate` with `platform-key:rotate` and `confirm: true`. This rewraps tenant KEKs and queues tenant projections without touching payloads; after projections sync, point `PLATFORM_ROOT_KEY_FILE` at the new key on all processes and renderers, remove the `_NEW` configuration, and restart.
- **Rotate tenant keys** using the key-rotation endpoints; rewrapping does not re-encrypt payloads. Follow the [key-rotation runbook](../runbooks/key-rotation.md).
- The **Git credential encryption key** protects stored provider credentials at rest; losing it means re-entering Git credentials.
- The **token signing key** mints access tokens. Rotating it invalidates outstanding tokens; decrypt-only renderers need the matching public key.

## Observability and alerting

- Scrape metrics from API and worker instances; [`docs/observability/prometheus-scrape.yml`](../observability/prometheus-scrape.yml) is a starting point.
- [`docs/observability/prometheus-alerts.yml`](../observability/prometheus-alerts.yml) contains example alerts. At minimum, alert on: API error rate and latency, outbox backlog age, Git sync failures, and worker liveness.
- Ship logs to a central store; `LOG_LEVEL=info` is a sensible production default.

## Capacity and scaling

- The outbox coalesces rapid changes, and per-destination changes within `GIT_SYNC_BATCH_WINDOW_SECONDS` (minimum 30) collapse into one Git commit to avoid provider throttling.
- Tune outbox polling (`OUTBOX_POLL_INTERVAL_MS`, `OUTBOX_BATCH_SIZE`) based on backlog metrics. `WORKER_CONCURRENCY` (default 10) bounds concurrent Git provider file operations per sync batch; lower it for strict provider rate limits, higher for large batches with headroom. Git provider 429 responses are retried per request honoring `Retry-After` / rate-limit reset headers.
- Rate limiting (`RATE_LIMIT_*`) protects the API; tune for your ingress topology so proxies do not double-count.
- Use `pnpm load:smoke` for a read-path smoke test against a running instance before and after capacity changes.

## Security posture

- Current audit status and checks: [security review](security-review.md).
- Transport: Clavis does not terminate TLS; put it behind HTTPS ingress or a mesh with mTLS.
- Authorization: scope API clients narrowly, list explicit tenants, and treat `secret-group:read-plaintext` as highly privileged.
- Git history: deleting a projection does not erase older encrypted copies from Git history, forks, clones, or caches.

## Go-live checklist

- [ ] Explicit image tags pinned in all deployment manifests
- [ ] Database backups configured and a restore tested
- [ ] Git destination branches allow direct commits from Clavis (no PR/MR-only protection)
- [ ] Migrations wired into the deployment pipeline
- [ ] Two or more API replicas and two or more workers
- [ ] Keys mounted from a secret store; access to the root key restricted and audited
- [ ] TLS in front of the API; workers off public ingress
- [ ] Metrics scraped and the four core alerts firing correctly in a staging run
- [ ] API clients scoped to explicit tenants and minimal scopes
- [ ] Git destination credentials tested; sync failure alerts routed to a runbook owner
- [ ] Rollback procedure documented (previous image tag + database position)
