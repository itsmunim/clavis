<p align="center">
  <img src="docs/assets/logo.svg" alt="Clavis logo" width="128" height="128">
</p>

<p align="center">
  <a href="https://github.com/itsmunim/clavis/actions/workflows/ci.yml"><img src="https://github.com/itsmunim/clavis/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <img src="docs/assets/coverage.svg" alt="Coverage">
</p>

# Clavis

## Table of contents

- [Overview](#overview)
- [Motivation: Centralised secret management, Git-driven delivery, and built-in key rotation](#motivation-centralised-secret-management-git-driven-delivery-and-built-in-key-rotation)
  - [A hub-and-spoke architecture](#a-hub-and-spoke-architecture)
  - [Encryption key rotation without re-encrypting secret payloads](#encryption-key-rotation-without-re-encrypting-secret-payloads)
  - [GitOps without making Git the secret management system](#gitops-without-making-git-the-secret-management-system)
  - [How Clavis compares](#how-clavis-compares)
  - [When Clavis is the right fit](#when-clavis-is-the-right-fit)
- [Deep dive: How it works](#deep-dive-how-it-works)
  - [1. Runtime API delivery](#1-runtime-api-delivery)
  - [2. GitOps delivery](#2-gitops-delivery)
- [Encryption model](#encryption-model)
- [Quick start](#quick-start)
- [GitOps setup](#gitops-setup)
  - [Database-free reverse renderer](#database-free-reverse-renderer)
- [Authentication](#authentication)
- [API overview](#api-overview)
  - [Deleting tenants and secret groups](#deleting-tenants-and-secret-groups)
  - [Individual secret keys](#individual-secret-keys)
  - [Templates](#templates)
  - [Key rotation](#key-rotation)
- [Runtime and scaling](#runtime-and-scaling)
- [Configuration](#configuration)
- [Deployment and transport security](#deployment-and-transport-security)
- [Local development](#local-development)
- [Security notes](#security-notes)
- [Current security checks](#current-security-checks)
- [License](#license)

## Overview

**Clavis** (Latin for “key”) is a lightweight, multi-tenant secret manager. It keeps secrets encrypted in a central store and delivers them as rendered configuration wherever workloads run — Kubernetes clusters, VMs, CI pipelines, or plain processes.

Clavis separates where secrets are managed from where they are decrypted and delivered. Secrets are managed once in the central, encrypted store; each delivery model decides where decryption happens:

| Delivery model | Where decryption happens | Status |
| --- | --- | --- |
| **Cluster GitOps** | Encrypted documents are projected to Git; a render-only Clavis instance in the target environment decrypts and renders them before apply. | Available |
| **Build-time injection** | Encrypted documents are projected to the application repository; a CI job renders them into the deployment bundle. | Building blocks available (render-only container and reverse-render endpoint); no packaged CI example yet |
| **Runtime API** | The application authenticates to the central API, which decrypts and returns rendered configuration on demand. | API available; no turnkey sidecar or init container yet |

Clavis is straightforward to operate: PostgreSQL is the source of truth, secret values are encrypted before storage, and the API service and background workers can run together or scale independently.

For a step-by-step setup guide, see [docs/setup-journey.md](docs/setup-journey.md). For production deployment guidance, see [docs/operations/production-readiness.md](docs/operations/production-readiness.md).

## Motivation: Centralised secret management, Git-driven delivery, and built-in key rotation

Managing secrets across multiple applications, environments, and Kubernetes clusters should not require maintaining encrypted copies in every repository, distributing decryption keys to every deployment pipeline, or coordinating manual re-encryption whenever a key changes.

Clavis takes a different approach: it separates where secrets are managed from where they are delivered.

Teams manage secrets in a central, encrypted management plane. Encrypted projections can then be synchronised to one or more Git destinations. At each destination, a lightweight Clavis instance runs in render-only mode, decrypts the required secrets, and renders them in the format the environment expects.

Applications that cannot wait for a Git round-trip can call the central API directly: the hub decrypts and returns rendered configuration over an authenticated, scoped API. A GitOps delivery layer remains the recommended default because it keeps an auditable, encrypted trail in Git.

### A hub-and-spoke architecture

Core Clavis acts as a central management hub connected to multiple delivery destinations (Git repositories).

The central Clavis instance owns the source of truth. Teams manage secrets through its API, organise them into tenants and secret groups, and control which destinations receive them.

Encrypted projections are synchronised to Git repositories. Each destination can have its own repository, deployment pipeline, and render-only Clavis instance. This is the cluster GitOps delivery model; the build-time injection model reuses the same hub and projections but renders in the application pipeline instead.

The destination instance does not need PostgreSQL or access to the central database. It only needs the encrypted projection and the cryptographic material required to decrypt it, which keeps the delivery side lightweight.

```mermaid
flowchart TB
    subgraph HUB["Central management plane"]
        TEAM["Teams and applications"]
        API["Clavis API"]
        DB[("PostgreSQL<br/>Encrypted source of truth")]
        SYNC["Git sync worker"]
        TEAM -->|"Manage secret groups"| API
        API <--> DB
        DB --> SYNC
    end
    SYNC -->|"Encrypted projection"| GIT1
    SYNC -->|"Encrypted projection"| GIT2
    SYNC -->|"Encrypted projection"| GIT3
    subgraph DEST1["Production"]
        GIT1["Git repository"]
        RENDER1["Clavis render-only"]
        K8S1["Kubernetes Secrets"]
        GIT1 --> RENDER1 --> K8S1
    end
    subgraph DEST2["Staging"]
        GIT2["Git repository"]
        RENDER2["Clavis render-only"]
        K8S2["Kubernetes Secrets"]
        GIT2 --> RENDER2 --> K8S2
    end
    subgraph DEST3["Other environment"]
        GIT3["Git repository"]
        RENDER3["Clavis render-only"]
        APP3["Application configuration"]
        GIT3 --> RENDER3 --> APP3
    end
    style HUB fill:#e8f0fe,stroke:#4285f4,color:#202124
    style DEST1 fill:#e8f5e9,stroke:#43a047,color:#202124
    style DEST2 fill:#e8f5e9,stroke:#43a047,color:#202124
    style DEST3 fill:#e8f5e9,stroke:#43a047,color:#202124
```

This architecture provides:

* **Central secret management.** Teams define and update secrets in one place rather than maintaining independent encrypted copies across repositories.
* **Independent destinations.** Encrypted projections can be synchronised to separate Git repositories for different applications, environments, clusters, or deployment boundaries.
* **Git-native delivery.** Each destination follows its own GitOps workflow. Changes move through Git, and existing CI/CD or GitOps tooling handles deployment.
* **Lightweight delivery nodes.** Render-only instances need neither a PostgreSQL connection nor access to the central database. They decrypt the projection and render the required configuration. A single node is usually sufficient, and Clavis can also run as a container during a CI workflow when rendering is needed there.
* **Clear separation of responsibilities.** The central instance handles management, access control, encryption, and synchronisation. Destination instances handle local rendering and delivery.

One central Clavis instance can serve many environments without requiring each environment to operate a full secret management service.

### Encryption key rotation without re-encrypting secret payloads

Key rotation is a common operational challenge with file-based secret encryption.

Tools such as SOPS and Sealed Secrets tie encrypted files to the keys that protect them. Changing those keys can require re-encrypting or re-sealing files, distributing new decryption material, and ensuring every destination can still decrypt its secrets. Across multiple repositories and environments, that coordination becomes difficult to maintain.

Clavis separates secret-payload encryption from key protection through envelope encryption.

Each secret group has its own data-encryption key (DEK) that encrypts the secret payload. Tenant key-encryption keys (KEKs) protect the DEKs, and the platform root key protects the tenant KEKs. The encryption of the payload is therefore independent of the keys protecting the DEK.

When a tenant KEK is rotated, Clavis unwraps the existing DEKs and rewraps them with the new KEK. The underlying secret payloads do not need to be decrypted and encrypted again.

The rotation flow is:

1. Clavis creates or provisions a new tenant KEK.
2. Existing DEKs are rewrapped with the new KEK.
3. The updated encrypted projections are synchronised to their configured Git destinations.
4. Destination renderers receive the updated documents and continue rendering secrets with the appropriate decryption material.

Clavis handles this Git synchronisation itself, so teams do not need to build and maintain a separate process. Rotation still produces new projection commits — the wrapped keys change — but the encrypted payloads themselves are never decrypted and re-encrypted.

Keys are rotated centrally while destinations continue using Git-driven delivery. This is especially useful when secrets are distributed across multiple repositories, clusters, and environments, where manually locating and re-encrypting every copy is error-prone.

### GitOps without making Git the secret management system

Clavis supports GitOps without requiring Git to be the primary place where secrets are authored and managed.

Teams manage secrets through Clavis, which maintains the encrypted source of truth and projects encrypted documents to the configured Git destinations. At deployment time, a render-only Clavis instance turns those documents into usable configuration.

For Kubernetes, this means rendering standard Kubernetes Secret manifests that the existing deployment process can apply. The same separation allows destinations to render other application configuration formats when needed.

A typical Argo CD or Flux workflow looks like this:

```mermaid
flowchart LR
    A["Clavis central API"] --> B["Encrypted Git projection"]
    B --> C["Git repository"]
    C --> D["CI job or Kubernetes Job"]
    D --> E["Clavis render-only container"]
    E --> F["Rendered manifests"]
    F --> G["Argo CD / Flux"]
    G --> H["Application workloads"]
    style A fill:#dbeafe,stroke:#2563eb,color:#172554
    style E fill:#dcfce7,stroke:#16a34a,color:#14532d
    style H fill:#fef3c7,stroke:#d97706,color:#78350f
```

The GitOps controller does not need to understand Clavis encryption. A preceding rendering step produces standard manifests, which can then be applied through the existing GitOps workflow.

This preserves GitOps declarative delivery while keeping secret management, encryption, and key rotation in Clavis.

Alternatively, the Clavis render-only container can run as a service in the cluster. You can wire it into Argo CD through a plugin or pre-sync hook that you implement and host; Clavis does not ship an Argo CD plugin.

### How Clavis compares

Clavis sits between file-encryption tools and full secrets management platforms. It offers more than encrypting files for Git, without the operational complexity of platforms built around dynamic credentials, PKI, and lease management.

| Approach | What it provides | Where Clavis is different |
| --- | --- | --- |
| Clavis | Central encrypted secret store, multi-tenancy, scoped API access, envelope encryption, key rotation, and multi-destination encrypted Git projection. | Combines central secret management with lightweight, Git-driven delivery. The central instance manages secrets and synchronisation; destination instances only need rendering capability. |
| Native Kubernetes Secrets | Cluster-native secret objects consumed through environment variables or volumes. | Provides central management, tenant isolation, encryption key hierarchies, and delivery across multiple clusters and environments. |
| Sealed Secrets | Encrypts Kubernetes Secret manifests for Git; an in-cluster controller decrypts them using its sealing key. | Provides a central API, tenant-aware key management, and automated encrypted projections to multiple destinations instead of relying on encrypted manifests and per-cluster sealing keys as the management model. |
| SOPS | Encrypts files in Git using age, PGP, or cloud KMS keys. | Provides a central secret store and secret-group model. Its Git projection offers a similar Git-friendly workflow, while envelope encryption and central synchronisation simplify key rotation across destinations. |
| External Secrets Operator (ESO) | Synchronises secrets from external providers into Kubernetes Secrets. | Is the secret store itself, providing the management and encryption layer instead of requiring another external provider. |
| HashiCorp Vault | A comprehensive secrets platform with dynamic credentials, leases, PKI, policies, and integrations. | Vault is the better fit when those capabilities are required. Clavis focuses on centralised static secret management and delivery with a smaller operational scope. |
| Secrets Store CSI Driver | Mounts secrets from external providers into workload volumes. | Provides the storage, management, and encryption layer itself rather than acting as a bridge to another provider. |

### When Clavis is the right fit

Clavis is particularly useful when:

* **You use Sealed Secrets across multiple clusters.** You want central secret management instead of treating encrypted Kubernetes manifests and cluster sealing keys as your source of truth. Clavis gives you one place to manage secrets and synchronise them to multiple destinations.
* **You use SOPS and GitOps but want more structured key management.** You want encrypted configuration in Git without making individual repositories and their encryption keys responsible for the lifecycle of your secrets. Clavis handles envelope encryption, key rotation, and encrypted Git synchronisation centrally.
* **You have multiple applications and environments.** You want teams to define secrets once and deliver them to different environments through independent Git repositories and deployment pipelines.
* **You want a central management plane without central runtime dependencies.** Your environments should not need access to the Clavis database or a full Clavis deployment. A render-only instance at each destination is sufficient.
* **You need a secret store, not a full secrets platform.** You need encrypted storage, tenant isolation, scoped access, key rotation, and reliable delivery, but not dynamic database credentials, PKI, or lease management. You may also need per-application rendering controlled through custom templates.

Clavis provides central secret management, encrypted distribution, and GitOps-friendly delivery across environments.

## Deep dive: How it works

PostgreSQL is the authoritative store. Clavis encrypts secret values before writing them to the database.

There are two concrete delivery flows. They map onto the delivery models above: the runtime API flow is the **Runtime API** model, and the GitOps flow serves both the **Cluster GitOps** and **Build-time injection** models depending on where the render step runs.

### 1. Runtime API delivery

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

The same GitOps flow also serves build-time injection: when the render step runs in the application repository's CI pipeline, the rendered configuration is packaged into the deployment bundle instead of being applied as cluster manifests.

## Encryption model

Clavis uses envelope encryption:

1. A 32-byte platform root key protects tenant key-encryption keys (KEKs).
2. Each tenant KEK protects the data-encryption keys (DEKs) for that tenant's secret groups.
3. Each DEK encrypts its secret-group payload using AES-256-GCM.

The platform root key is supplied through `PLATFORM_ROOT_KEY_FILE` as a key file. KMS-backed key providers are not available yet; store the key file using your platform's secret-management mechanism and mount it at runtime.

Platform root-key rotation uses an explicit two-key handover. Mount the next root key at `PLATFORM_ROOT_KEY_FILE_NEW` on the API, workers, and render-only instances, configure that path and restart the processes so they load both keys, then call `POST /api/v1/platform/root-key/rotate` with a client that has the `platform-key:rotate` scope and `confirm: true`. Clavis compares the two keys first (identical keys are rejected without doing work), rewraps every tenant KEK under the new root key, records the active key fingerprint, and queues tenant projection updates. DEKs and encrypted payloads are not changed. KMS or an external secret controller can project both key files; no Clavis KMS adapter is required for this flow.

Git projections contain encrypted payloads and wrapped keys. They do not contain plaintext secret values, unwrapped DEKs, or unwrapped KEKs.

```mermaid
flowchart TB
    ROOT["Platform root key"]
    KEK["Tenant key-encryption key (KEK)"]
    DEK["Secret group data-encryption key (DEK)"]
    DATA["Encrypted secret payload"]
    ROOT -->|"Wraps"| KEK
    KEK -->|"Wraps"| DEK
    DEK -->|"Encrypts"| DATA
    style ROOT fill:#dbeafe,stroke:#2563eb,color:#172554
    style KEK fill:#e0e7ff,stroke:#4f46e5,color:#312e81
    style DEK fill:#dcfce7,stroke:#16a34a,color:#14532d
    style DATA fill:#fef3c7,stroke:#d97706,color:#78350f
```

## Quick start

The following starts Clavis and PostgreSQL locally using the published container image.

### 1. Generate keys

```sh
mkdir clavis-quickstart && cd clavis-quickstart

docker run --rm --user "$(id -u):$(id -g)" \
  -v "$PWD/secrets:/secrets" \
  ghcr.io/itsmunim/clavis:v0.1.1 \
  node scripts/generate-keys.mjs /secrets

docker run --rm --user "$(id -u):$(id -g)" \
  -v "$PWD/secrets:/secrets" \
  -e TOKEN_SIGNING_KEY_FILE=/secrets/token-signing-key \
  -e BOOTSTRAP_TOKEN_FILE=/secrets/bootstrap-token \
  ghcr.io/itsmunim/clavis:v0.1.1 \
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
  ghcr.io/itsmunim/clavis:v0.1.1 \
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
  ghcr.io/itsmunim/clavis:v0.1.1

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
2. Provide a Git provider credential and configure the destination repository and branch. Destinations are unique per provider, repository, and branch, so the same repository can be used on multiple branches. Clavis commits directly to the configured branch: the credential and branch protection rules must allow direct commits/pushes from Clavis (pull-request/merge-request sync workflows are not supported).
3. Link a tenant to the destination using `gitDestinationId`.
4. Configure the tenant and secret groups with their desired projection paths and file formats.
5. Test the destination, then trigger a sync or let the outbox worker process changes.
6. In your deployment pipeline, fetch the committed encrypted documents and call `POST /api/v1/render/kubernetes-secret` (or `POST /api/v1/render/secret-group` for non-Kubernetes configuration).
7. Apply the returned manifest or rendered output to the target environment.

The default projection layout is:

```text
clusters/prod/tenants/<tenantId>/tenant.yaml
clusters/prod/tenants/<tenantId>/secret-groups/<secretGroupId>.yaml
```

The tenant document contains the wrapped tenant key versions needed to decrypt its secret groups. Secret-group documents contain encrypted payloads and wrapped DEKs.

### Database-free reverse renderer

For GitOps workloads, run a separate Clavis instance with `RUNTIME_PROFILE=decrypt-only`. This profile:

- Does not connect to PostgreSQL.
- Exposes `POST /api/v1/render/kubernetes-secret` and `POST /api/v1/render/secret-group`, health checks, metrics, and Swagger.
- Verifies tokens using the public signing key.
- Decrypts committed Clavis documents using the platform root key.
- Can return either a Kubernetes Secret manifest or a templated/plaintext secret group for VMs, containers, and other non-Kubernetes targets.

Example:

```sh
RUNTIME_PROFILE=decrypt-only \
ROLE=api \
PLATFORM_ROOT_KEY_FILE=/run/secrets/platform-root-key \
TOKEN_PUBLIC_KEY_FILE=/run/secrets/token-public-key
```

The renderer still needs the platform root key because it must unwrap tenant keys and decrypt secret-group payloads. It does not need the database or token-signing private key.

**Decrypt-only limitations.** The renderer is stateless and has no database lookup. It validates the signed documents and their embedded status only. Removing a tenant or secret-group document from the Git branch is what prevents a new fetch/render; previously fetched documents, cached copies, and Git history remain decryptable with the platform root key until you rotate it. During a network partition or Git destination outage, or while sync/deletion events are pending, the Git projection can be stale and decrypt-only may serve outdated documents. If a deployment needs immediate revocation or strictly current state, call the database-backed API directly (for example `GET .../plaintext` or `POST .../kubernetes-secret`); those routes verify tenant and secret-group existence on every request and return 404 after deletion. Decrypt-only renders are not audited and JWT revocation is limited to token expiry. See [Production readiness](docs/operations/production-readiness.md#decrypt-only-limitations).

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

The `secret-group:read-plaintext` scope is privileged: it permits full plaintext reads and Kubernetes Secret rendering. Single-key access uses the narrower `secret-group:key:read` and `secret-group:key:write` scopes instead. Keep client scopes narrow and access tokens short-lived.

Deleting a tenant requires `tenant:delete` and `?confirm=<tenant-name>`; it is irreversible and purges all tenant data (see [Deleting tenants and secret groups](#deleting-tenants-and-secret-groups)).

## API overview

All application routes are under `/api/v1`. The full request and response schemas are available in Swagger at `/docs`.

| Area | Main operations |
| --- | --- |
| Tenants | Create, read, update, and permanently delete tenants |
| Secret groups | Create, list, read, update, read/set/delete individual keys, permanently delete, and render secret groups |
| Rendering | Render a database-backed secret group or reverse-render encrypted Git documents |
| Keys | Rotate tenant keys, list key versions, rewrap secret-group keys, retire old keys, and rotate the platform root key |
| Git destinations | Configure repositories, test connections, preview changes, sync, and inspect sync status |
| Templates | Define reusable JSON/YAML Handlebars output templates |
| API clients | Register, rotate, disable, and delete machine clients |
| OAuth | Exchange client credentials for access tokens |

Useful endpoints:

```text
POST   /api/v1/tenants
DELETE /api/v1/tenants/:tenantId?confirm=<tenant-name>
POST   /api/v1/tenants/:tenantId/secret-groups
GET    /api/v1/tenants/:tenantId/secret-groups
GET    /api/v1/tenants/:tenantId/secret-groups/:secretGroupId/plaintext
GET    /api/v1/tenants/:tenantId/secret-groups/:secretGroupId/keys/:key
PUT    /api/v1/tenants/:tenantId/secret-groups/:secretGroupId/keys/:key
DELETE /api/v1/tenants/:tenantId/secret-groups/:secretGroupId/keys/:key
POST   /api/v1/tenants/:tenantId/secret-groups/:secretGroupId/kubernetes-secret
POST   /api/v1/render/kubernetes-secret
POST   /api/v1/render/secret-group

POST /api/v1/platform/root-key/rotate

POST /api/v1/tenants/:tenantId/keys/rotate
POST /api/v1/tenants/:tenantId/rewrap

POST /api/v1/git-destinations
POST /api/v1/git-destinations/:destinationId/test
POST /api/v1/git-destinations/:destinationId/sync

POST /api/v1/clients
POST /api/v1/oauth/token
```

### Deleting tenants and secret groups

Deletion is permanent and irreversible. Deleting a secret group removes its encrypted payload from PostgreSQL and removes its document from the linked Git destination. Deleting a tenant (`DELETE /api/v1/tenants/:tenantId?confirm=<exact tenant name>`, scope `tenant:delete`) permanently deletes the tenant, cascades every secret group, deletes all tenant key versions and rotation jobs, removes the tenant document from the linked Git destination before the database commit, and queues durable per-group deletion jobs for the remaining Git documents. Audit records are retained.

> **Irreversible action:** Deleting a tenant removes all secret groups, encryption keys, encrypted values, and Git-projected files. It cannot be undone or recovered. Audit records are kept. Confirm by passing the exact tenant name in `confirm`. Repeat deletes return 404. Removal from the current Git branch does not rewrite Git history, forks, clones, or caches; rotate the platform root key if previously fetched ciphertext must be made undecryptable.

### Individual secret keys

The single-key endpoints require `secret-group:key:read` (GET) or `secret-group:key:write` (PUT/DELETE) and accept URL-safe key names matching `[-._a-zA-Z0-9]+` (max 253 characters, not `.` or `..`).

- `GET .../keys/:key` returns `{ key, value, payloadVersion, revision, rowVersion }` with `Cache-Control: no-store`. The read is audited.
- `PUT .../keys/:key` with `{ "value": "..." }` upserts one key, re-encrypts the payload, and queues a Git projection update. It returns `{ key, revision, rowVersion }`.
- `DELETE .../keys/:key` removes one key and returns 204.

Single-key writes serialize on the secret-group row, so concurrent key updates are safe. Whole-payload `PUT` and metadata `PATCH` continue to use `If-Match: <rowVersion>` optimistic concurrency; if they race with a key write they receive 412 and must refresh.

### Templates

Clavis supports reusable Handlebars templates for customizing rendered JSON or YAML output. Register each template with `format: "json"` or `format: "yaml"`; the format is immutable and deterministically selects the parser used for both template content validation and rendered output (there is no JSON/YAML fallback). Content and rendered output must parse as an object in the declared format. For Git projections the tenant/group `syncFileExtension` must match the template format.

Canonical Clavis document kinds (`EncryptedTenant`, `EncryptedSecretGroup`) keep strict field validation; any other kind is accepted as a custom output document. The Git projection template context includes the usual fields plus `tenantDocument` (tenant projections) and `secretGroupDocument` (secret-group projections); use the `json` helper to embed a canonical document verbatim, for example:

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

**Platform root-key rotation** is a separate, platform-wide operation (`POST /api/v1/platform/root-key/rotate`, scope `platform-key:rotate`, `confirm: true`). It rewraps every tenant KEK from the current root key (`PLATFORM_ROOT_KEY_FILE`) to the staged next root key (`PLATFORM_ROOT_KEY_FILE_NEW`), updates the persisted active-root-key fingerprint, and queues tenant document projections so Git renderers receive the rewrapped key material. It refuses to run if the two keys are identical, if the next key is already active, or if tenant key rotation jobs are queued or running. After the rotation completes and tenant projections have synced, roll `PLATFORM_ROOT_KEY_FILE` to the new key on all processes and renderers, remove `PLATFORM_ROOT_KEY_FILE_NEW`, and restart.

## Runtime and scaling

Clavis is distributed as one container image with three runtime roles:

| Role | Responsibility |
| --- | --- |
| `all` | Runs the API and background workers in one process. Convenient for local use and small deployments. |
| `api` | Serves HTTP requests. |
| `worker` | Processes asynchronous key rewrap jobs and Git sync outbox events. |

For a production deployment, run one or more API instances and one or more worker instances against the same PostgreSQL database.

Workers coordinate through PostgreSQL. They safely claim work from the outbox one destination batch at a time so multiple workers can share the queue, and destination-level locking prevents concurrent workers from writing conflicting updates to the same repository destination. Changes for one destination are batched within a configurable window (`GIT_SYNC_BATCH_WINDOW_SECONDS`, minimum 30 seconds, default 30) and committed together in a single Git commit to avoid provider throttling. The outbox coalesces rapid changes to the same secret group or tenant so bursts collapse into one projection. Within a batch, remote file reads use bounded concurrency (`WORKER_CONCURRENCY`, default 10), and Git provider rate-limit responses are retried per request while honoring `Retry-After` / rate-limit reset headers.

Git sync requires a configured `GIT_CREDENTIAL_ENCRYPTION_KEY_FILE`, a working Git destination, and a tenant linked to that destination. Key rewrap jobs do not depend on Git destinations.

A real-GitLab benchmark (1 API, 2 workers, 4 branches × 100 groups, `WORKER_CONCURRENCY=50`) is documented in [docs/operations/benchmark-2026-12-27-gitlab.md](docs/operations/benchmark-2026-12-27-gitlab.md).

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
| `PLATFORM_ROOT_KEY_FILE_NEW` | No | Staged next root key file used by `POST /api/v1/platform/root-key/rotate` |
| `TOKEN_SIGNING_KEY_FILE` | API / all roles | Ed25519 private signing key |
| `TOKEN_PUBLIC_KEY_FILE` | Decrypt-only | Ed25519 public key used to verify tokens |
| `GIT_CREDENTIAL_ENCRYPTION_KEY_FILE` | Git destinations | 32-byte key used to encrypt stored Git credentials |
| `ROLE` | No | `all`, `api`, or `worker`; default `all` |
| `RUNTIME_PROFILE` | No | `full` or `decrypt-only`; default `full` |
| `PORT` | No | HTTP port; default `3000` |
| `CLIENT_ACCESS_TOKEN_TTL_SECONDS` | No | Access-token lifetime; default `900` seconds |
| `DATABASE_SSL` | No | Enable TLS for the PostgreSQL connection; default `false` |
| `WORKER_CONCURRENCY` | No | Maximum concurrent Git provider file operations per sync batch; default `10` |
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
docker pull ghcr.io/itsmunim/clavis:v0.1.1
```

Releases are created through **Actions → CI → Run workflow** in this repository. Select the semantic-version increment (`patch`, `minor`, or `major`).

The release workflow also pins every documented image reference to the released tag (for example `ghcr.io/itsmunim/clavis:v0.1.1`) and syncs `package.json`, committing the result with `[skip ci]` before tagging. For production, always pull an explicit version tag rather than `latest`.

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
- Treat `secret-group:read-plaintext` as highly privileged. Grant `secret-group:key:read` and `secret-group:key:write` only to clients that need individual-key access; `tenant:delete` is destructive.
- Plaintext and token responses are sent with no-cache headers; plaintext reads (including single-key reads) are audited.
- Secret-group and tenant deletion is hard delete and irreversible; audit records are retained, but database backups/point-in-time recovery and Git history keep older encrypted copies until they expire. Rotate the platform root key if complete cryptographic revocation is required.
- Decrypt-only instances cannot verify tenant existence or current state; during partition or pending sync they may render stale documents. Use the database-backed API directly when immediate revocation or freshness is required.
- API client secrets are shown once and stored by Clavis as scrypt hashes.
- Bootstrap tokens carry only the `client:manage` scope, no tenant access, and expire after one hour by default (`BOOTSTRAP_TOKEN_TTL_HOURS`).
- Git credentials are encrypted with a separate key and are never returned by the API.
- Deleting a Git projection does not erase older encrypted copies from Git history, forks, clones, or caches.
- Legitimate tenants/secret groups can be suspended for temporary pause (reversible) or permanently deleted (irreversible).

## Current security checks

Last recorded audit: **28 December 2026**.

| Check | Result |
| --- | --- |
| Production dependency audit | No reported issues |
| Full dependency audit | No reported issues |
| Lint, typecheck, and build | Passed |
| Test suite | 225 tests passed (172 unit + 53 integration) |
| Line coverage | 90.4% (branches 80.9%, functions 94.6%) |

## License

Clavis is licensed under the Apache License, Version 2.0. See [LICENSE](LICENSE) for the full license text.

---

Clavis is built around a simple idea: **manage secrets centrally, keep stored and Git-projected values encrypted, and deliver secrets where workloads need them.**
