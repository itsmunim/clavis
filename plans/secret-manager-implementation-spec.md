# Secret Manager Service --- Implementation Specification

**Status:** Proposed implementation specification\
**Audience:** Engineering agents and implementers\
**Primary stack:** NestJS, TypeScript, PostgreSQL, Docker\
**Deployment model:** One logical service; one or more horizontally
scaled API/worker replicas\
**Primary use case:** Multi-tenant secret-group storage with envelope
encryption and optional Git synchronization

------------------------------------------------------------------------

## 1. Purpose and scope

Build a standalone secret-management service that provides:

1.  Tenant lifecycle and tenant-scoped encryption-key management.
2.  Secret groups: named, versioned collections of sensitive key-value
    pairs.
3.  Envelope encryption of each secret group's complete payload.
4.  Versioned tenant Key Encryption Keys (KEKs).
5.  Rewrapping of secret-group Data Encryption Keys (DEKs) when a tenant
    KEK is rotated.
6.  Optional synchronization of encrypted secret-group documents to
    GitHub or GitLab repositories.
7.  Configurable JSON/YAML output templates for Git synchronization.
8.  A Docker image suitable for local development and production
    deployment.
9.  Horizontal scaling without relying on process-local state for
    correctness.

The service is the source of truth for tenant and secret-group records.
Git synchronization is a downstream projection of the encrypted database
state. Git must never receive plaintext secret values or plaintext DEKs.

### 1.1 Non-goals for the first release

-   Injecting plaintext secrets directly into applications.
-   Replacing Kubernetes Secret controllers or External Secrets
    Operator.
-   Managing the lifecycle or rotation of credentials at their
    destination systems (for example, changing a database user's
    password).
-   Providing a general-purpose KMS/HSM implementation.
-   Supporting arbitrary user-supplied executable templates.
-   Guaranteeing that a KEK rotation can recover data after the KEK and
    all recoverable key backups have been destroyed.
-   Multi-region active-active writes. PostgreSQL is the consistency
    boundary for the first release.

The service may later integrate with cloud KMS/HSM providers and
Kubernetes controllers.

------------------------------------------------------------------------

## 2. Terminology and cryptographic model

Use these terms consistently in code, API names, documentation and
database columns.

  -----------------------------------------------------------------------
  Term                                Meaning
  ----------------------------------- -----------------------------------
  Tenant                              Top-level security and ownership
                                      boundary.

  Secret group                        A named collection of sensitive
                                      key-value pairs owned by one
                                      tenant.

  Payload                             The complete JSON object containing
                                      a secret group's key-value pairs.

  DEK                                 Data Encryption Key. A random key
                                      used to encrypt one secret-group
                                      payload.

  KEK                                 Key Encryption Key. A tenant-scoped
                                      key version used to wrap/unwrap
                                      DEKs.

  Wrapped DEK                         The DEK encrypted by a KEK. It is
                                      safe to persist alongside
                                      ciphertext, subject to key
                                      protection.

  KEK version                         Monotonically increasing integer
                                      scoped to a tenant, starting at
                                      `1`.

  Ciphertext                          Authenticated encrypted
                                      representation of the complete
                                      payload.

  Git destination                     Configuration describing where
                                      encrypted secret-group documents
                                      are synchronized.

  Git projection                      The rendered encrypted document
                                      written to a Git repository.

  Rewrap                              Decrypt a wrapped DEK using its old
                                      KEK version and wrap the same DEK
                                      using a new KEK version. Payload
                                      ciphertext is unchanged.
  -----------------------------------------------------------------------

### 2.1 Envelope encryption

For each secret group:

1.  Generate a cryptographically secure random 256-bit DEK.
2.  Serialize the complete secret payload as UTF-8 JSON.
3.  Encrypt that serialized payload using AES-256-GCM and a fresh 96-bit
    nonce.
4.  Wrap the DEK using the tenant's active KEK version.
5.  Persist the ciphertext, nonce, authentication tag, wrapped DEK,
    algorithm identifiers and key-version metadata.
6.  Discard plaintext DEK and plaintext serialized payload from
    application memory as soon as practical.

The KEK must not be stored in plaintext in PostgreSQL. The
implementation must use a `KeyEncryptionProvider` abstraction. The
initial local/self-managed provider may store KEK material only when
encrypted under a separately supplied platform root key. Production
deployments should use a KMS/HSM-backed provider where possible.

**Important:** Encrypting a KEK with a platform root key is still a
hierarchy of envelope encryption. The root key must be supplied through
a protected deployment secret, mounted secret file, HSM or KMS
integration. It must not be baked into the Docker image, committed to
Git, or stored beside its wrapped key material in the same database.

### 2.2 Recommended cryptographic defaults

-   Payload encryption: `AES-256-GCM`.
-   DEK size: 32 random bytes.
-   GCM nonce: 12 random bytes, newly generated for every encryption
    operation.
-   GCM tag: 16 bytes.
-   Randomness: operating-system cryptographically secure random
    generator (`crypto.randomBytes` in Node.js).
-   Serialization: UTF-8 JSON with deterministic serialization
    recommended for stable hashing, but encryption correctness must not
    depend on stable property ordering.
-   Key wrapping: provider-defined authenticated encryption or KMS
    wrapping operation. Record the wrapping algorithm/provider and key
    identifier.
-   Do not implement custom cryptographic primitives.
-   Do not reuse a nonce with the same AES-GCM key. A new DEK per
    secret-group payload write makes nonce management simpler, but still
    generate a fresh nonce for every encryption.

Use authenticated additional data (AAD) to bind ciphertext to its
intended context. AAD should include at least:

-   service/application identifier;
-   tenant ID;
-   secret-group ID;
-   secret-group payload version;
-   encryption format version.

The exact encoding must be canonical and versioned. AAD values must be
independently loaded from trusted database/API context, not blindly
accepted from the encrypted document. AAD mismatch must cause decryption
to fail.

### 2.3 What rotation does and does not do

A routine KEK rotation creates a new KEK version and rewraps each
existing secret group's DEK. It does **not** require decrypting or
re-encrypting payload ciphertext.

If the old KEK is suspected to have been compromised, rewrapping alone
does not protect ciphertext copies an attacker may already have
obtained. The incident procedure must include access revocation, audit
review and assessment of whether underlying credentials and/or DEKs must
be rotated. If plaintext DEKs were exposed, create new DEKs and
re-encrypt affected payloads. If plaintext credentials may have been
exposed, rotate those credentials at their actual systems.

Do not describe a successful rewrap as remediation of all possible
consequences of a key compromise.

------------------------------------------------------------------------

## 3. High-level architecture

``` mermaid
flowchart TB
    Client[Admin / Platform API Client] --> API[NestJS API]
    API --> Auth[Authentication and Authorization]
    API --> DB[(PostgreSQL)]
    API --> Outbox[Transactional Outbox]

    DB --> Worker[Background Workers]
    Outbox --> Worker

    Worker --> Crypto[Encryption Service]
    Crypto --> KeyProvider[Key Encryption Provider]
    KeyProvider --> Root[KMS / HSM / Protected Root Key]

    Worker --> GitSync[Git Sync Worker]
    GitSync --> GitHub[GitHub]
    GitSync --> GitLab[GitLab]

    API --> DB
    Worker --> DB
```

### 3.1 Logical modules

Organize the NestJS application into modules with explicit boundaries:

-   `AuthModule`: service authentication, authorization and tenant
    access checks.
-   `TenantsModule`: tenant creation, retrieval, lifecycle and
    key-version metadata.
-   `KeyManagementModule`: KEK generation, activation, retirement,
    unwrap and rewrap operations.
-   `SecretGroupsModule`: secret-group CRUD, encryption and decryption.
-   `CryptoModule`: payload encryption/decryption and canonical AAD
    construction.
-   `KeyProvidersModule`: provider interface and implementations.
-   `GitDestinationsModule`: Git provider configuration and credential
    references.
-   `GitSyncModule`: outbox consumption, template rendering,
    GitHub/GitLab operations and retry handling.
-   `RotationModule`: tenant key rotation and rewrap jobs.
-   `AuditModule`: append-only audit events.
-   `HealthModule`: liveness, readiness and dependency health.
-   `MetricsModule`: operational metrics.

Keep controllers thin. Business logic belongs in application services.
Database access belongs in repositories or a clearly defined persistence
layer.

### 3.2 API and worker deployment

The first deployment may run API and workers in one NestJS
process/container. The architecture must nevertheless support
independent API and worker replicas later.

Recommended configuration:

-   `ROLE=all`: API and workers in one process (development/small
    deployment).
-   `ROLE=api`: API only.
-   `ROLE=worker`: outbox, Git sync and rotation workers only.

All roles use the same PostgreSQL database and shared key-provider
configuration.

Do not use an in-memory queue as the durable work queue. Process-local
queues lose work on restart, are not shared by replicas and can produce
inconsistent behavior when horizontally scaled.

Use a PostgreSQL transactional outbox and worker leasing/claiming for
the first release. A separate broker (for example, SQS, RabbitMQ or
Kafka) can be introduced later without changing domain semantics.

------------------------------------------------------------------------

## 4. Domain model

### 4.1 Tenant

A tenant is the root security boundary. Tenant IDs must be immutable,
globally unique identifiers (UUIDs or ULIDs).

Suggested fields:

``` text
Tenant
- id
- name
- status: ACTIVE | SUSPENDED | DELETING | DELETED
- active_kek_version
- created_at
- updated_at
- metadata (non-sensitive JSONB, optional)
```

KEK versions should be stored in a separate table, not embedded as an
unstructured JSON object in the tenant row.

On tenant creation:

1.  Authenticate and authorize the caller.
2.  Create the tenant and its initial KEK version in a single logical
    operation.
3.  Generate KEK material through the configured provider.
4.  Persist only the provider's protected/wrapped representation and
    non-secret metadata.
5.  Set `active_kek_version = 1`.
6.  Write an audit event.
7.  Return the tenant metadata, never plaintext KEK material.

If key generation occurs outside the database transaction, design for
orphaned provider keys and retry-safe creation. Use an idempotency key
for tenant creation.

### 4.2 Tenant KEK version

Suggested fields:

``` text
TenantKeyVersion
- id
- tenant_id
- version: integer
- provider
- provider_key_id
- wrapped_key_material (nullable if provider stores key remotely)
- wrapping_algorithm
- status: PREPARING | ACTIVE | DECRYPT_ONLY | DISABLED | DESTROYED
- created_at
- activated_at
- retired_at
- created_by
```

Constraints:

-   Unique `(tenant_id, version)`.
-   At most one `ACTIVE` KEK version per tenant.
-   Version numbers increase monotonically and are never reused.
-   A version in `DECRYPT_ONLY` may unwrap existing DEKs but must not
    wrap new DEKs.
-   `DISABLED` and `DESTROYED` versions cannot be used for cryptographic
    operations.
-   Do not destroy an old key version until no live secret group
    references it, all required backups/retention obligations have been
    considered, and an authorized operator has approved retirement.

For a KMS-backed provider, `provider_key_id` may identify a KMS key or
key resource and the provider may manage material externally. For a
self-managed provider, `wrapped_key_material` stores KEK material
encrypted under the platform root key.

### 4.3 Secret group

A secret group is a complete encrypted payload, not a set of
independently encrypted values.

Suggested fields:

``` text
SecretGroup
- id
- tenant_id
- name
- description (optional, non-sensitive)
- status: ACTIVE | DELETING | DELETED
- payload_version: integer
- encryption_format_version: integer
- payload_algorithm
- wrapping_provider
- wrapping_key_id
- kek_version: integer
- wrapped_dek: bytea / base64 text
- payload_nonce: bytea
- payload_ciphertext: bytea
- payload_auth_tag: bytea (or provider/library representation)
- payload_hash (optional keyed or non-sensitive integrity/version hash; never plaintext)
- metadata: JSONB (strictly non-secret)
- tags: JSONB or normalized table
- created_at
- updated_at
- created_by
- updated_by
```

Constraints:

-   Unique `(tenant_id, name)` unless product requirements explicitly
    allow duplicate names.
-   Foreign key from `(tenant_id, kek_version)` to the tenant
    key-version record.
-   All secret-group reads and writes must be tenant-scoped.
-   Payload version increments on every successful payload change.
-   Metadata and tags must be validated as non-sensitive. Do not allow
    arbitrary plaintext secret values to be placed in metadata.
-   The API must never return decrypted payloads in list endpoints.

The `wrapped_dek` is associated with exactly one secret-group payload
version. Any payload update creates a new DEK and replaces the
ciphertext and wrapped DEK atomically.

### 4.4 Git destination

A tenant may have zero or more Git destinations. If the initial product
supports only one destination per tenant, retain a schema that can
evolve to multiple destinations.

Suggested fields:

``` text
GitDestination
- id
- tenant_id
- provider: GITHUB | GITLAB
- display_name
- repository_owner_or_group
- repository_name
- repository_id (optional provider-specific immutable ID)
- branch
- base_path
- file_extension: json | yaml
- output_template
- credential_reference
- sync_mode: DIRECT_COMMIT | PULL_REQUEST | MERGE_REQUEST
- status: ACTIVE | PAUSED | ERROR
- created_at
- updated_at
```

Do not store Git credentials as ordinary plaintext columns. Prefer a
credential reference to a platform credential store/KMS-encrypted
credential record. If credentials are stored in PostgreSQL, encrypt them
with a separate service-level credential-encryption key and restrict
access to the Git worker. Never use a tenant's secret-group DEK or KEK
to encrypt Git provider credentials.

Support least-privilege Git credentials:

-   GitHub: fine-grained token or GitHub App installation token scoped
    to the required repository and contents permission.
-   GitLab: project/group access token or deploy token with the minimum
    required repository write permissions.

Do not log credentials, authorization headers, rendered request headers
or credential-bearing URLs.

### 4.5 Transactional outbox

Suggested fields:

``` text
OutboxEvent
- id
- aggregate_type
- aggregate_id
- tenant_id
- event_type
- payload (JSONB; no plaintext secrets or keys)
- created_at
- available_at
- status: PENDING | PROCESSING | COMPLETED | DEAD
- attempts
- locked_by
- locked_until
- last_error_code
- completed_at
```

Outbox events should contain identifiers and version numbers, not secret
payloads, plaintext DEKs, KEKs or Git credentials.

Create/update the domain record and its outbox event in the same
PostgreSQL transaction. This guarantees that a committed secret-group
update cannot silently lose its Git-sync request.

------------------------------------------------------------------------

## 5. Encryption and decryption flows

### 5.1 Create a secret group

Input includes a tenant ID, name, optional non-sensitive metadata/tags
and a plaintext key-value payload.

Flow:

1.  Authenticate caller and authorize write access to the tenant.
2.  Validate tenant is active.
3.  Read the tenant's active KEK version.
4.  Generate a new DEK using a CSPRNG.
5.  Serialize payload to UTF-8 JSON.
6.  Build canonical AAD using tenant ID, secret-group ID, payload
    version and format version.
7.  Encrypt payload using AES-256-GCM.
8.  Wrap DEK with the active tenant KEK version.
9.  In a PostgreSQL transaction:
    -   insert the secret group;
    -   insert a `SECRET_GROUP_CREATED` outbox event for each active Git
        destination;
    -   insert audit metadata.
10. Clear sensitive buffers as far as practical.
11. Return secret-group metadata only. Do not return plaintext payload
    or DEK by default.

The service should generate the secret-group ID before encryption so it
can be included in AAD.

### 5.2 Update a secret group

Treat a payload update as a new immutable payload version:

1.  Read the current secret-group row and version.
2.  Validate tenant ownership and expected version
    (`If-Match`/optimistic concurrency).
3.  Generate a fresh DEK.
4.  Encrypt the complete new payload using a new nonce and AAD
    containing the next payload version.
5.  Wrap the DEK using the tenant's current active KEK version.
6.  Atomically update the encrypted payload and version, and insert
    outbox events.
7.  Retain prior versions only if product retention requirements require
    them. If retained, retain their wrapped DEKs and record their KEK
    versions. They must be included in rewrap and retirement checks.
8.  Return metadata only.

A metadata-only update should not need to decrypt or re-encrypt the
payload. It should still produce a Git projection event if the rendered
document includes that metadata.

### 5.3 Read/decrypt a secret group

Provide a tightly controlled endpoint for authorized consumers that
genuinely need plaintext.

1.  Authenticate caller.
2.  Authorize tenant and secret-group access.
3.  Load encrypted record and referenced KEK version.
4.  Ask `KeyEncryptionProvider` to unwrap the DEK.
5.  Reconstruct AAD from trusted database values.
6.  Decrypt and authenticate AES-GCM payload.
7.  Parse JSON and validate expected object shape.
8.  Return plaintext only to an authorized caller over TLS.
9.  Never cache plaintext across tenants or persist it in logs/traces.

Prefer a separate permission such as `secret-group:read-plaintext`;
metadata-read permission must not imply plaintext access. Consider
disabling plaintext retrieval from the administrative API entirely and
exposing it only through a dedicated workload identity path.

### 5.4 Rewrap a DEK

For a secret group whose `kek_version` is older than the active tenant
KEK version:

1.  Read secret group and its current row version.
2.  Resolve the old KEK version from the record.
3.  Unwrap the existing DEK using the old KEK.
4.  Wrap the same DEK using the tenant's target KEK version.
5.  Update only `wrapped_dek`, `kek_version`, provider/key metadata and
    row update metadata.
6.  Do not modify payload nonce, ciphertext, authentication tag, payload
    version or AAD inputs.
7.  Use optimistic concurrency so a concurrent payload update is not
    overwritten.
8.  Emit an audit event and Git-sync outbox event if the Git document
    includes wrapping metadata.
9.  Clear the plaintext DEK from memory as soon as practical.

The worker must be idempotent. If the secret group already references
the target KEK version, mark the job complete without changing it.

### 5.5 Key rotation and rewrap are separate operations

The API operation that rotates a tenant key creates and activates a new
KEK version. It does not synchronously rewrap every secret group.

The rewrap operation is asynchronous and processes all eligible secret
groups. It must report progress and failures.

Normal rotation should allow old versions to remain `DECRYPT_ONLY`
during migration. An emergency compromise workflow may require immediate
disablement, but that can make records not yet rewrapped unavailable.
The product must make this trade-off explicit.

------------------------------------------------------------------------

## 6. API specification

Use a versioned prefix such as `/api/v1`. Use UUID/ULID identifiers
consistently. Return standard JSON error bodies and correlation IDs.

### 6.1 Tenant endpoints

#### `POST /api/v1/tenants`

Create tenant and initial KEK version.

Request:

``` json
{
  "name": "customer-a",
  "metadata": {
    "environment": "production"
  }
}
```

Response `201`:

``` json
{
  "id": "tenant-id",
  "name": "customer-a",
  "status": "ACTIVE",
  "activeKekVersion": 1,
  "createdAt": "2026-01-01T12:00:00Z"
}
```

No key material is returned.

#### `GET /api/v1/tenants/:tenantId`

Return tenant metadata and active key version. Never return wrapped or
plaintext key material unless a narrowly scoped internal administrative
API explicitly requires it.

#### `PATCH /api/v1/tenants/:tenantId`

Update allowed non-sensitive tenant metadata/status. Key lifecycle
changes use dedicated endpoints.

### 6.2 Secret-group endpoints

#### `POST /api/v1/tenants/:tenantId/secret-groups`

Request:

``` json
{
  "name": "database-credentials",
  "description": "Production database credentials",
  "data": {
    "username": "app-user",
    "password": "sensitive-value"
  },
  "metadata": {
    "application": "orders"
  },
  "tags": ["production", "database"]
}
```

Response `201` contains identifiers, versions and timestamps only.

#### `GET /api/v1/tenants/:tenantId/secret-groups`

List metadata only. Support pagination, filters and stable ordering.
Never decrypt all payloads for a list request.

#### `GET /api/v1/tenants/:tenantId/secret-groups/:secretGroupId`

Return metadata and encryption metadata safe for authorized operators.
Do not return plaintext.

#### `PUT /api/v1/tenants/:tenantId/secret-groups/:secretGroupId`

Replace the complete payload. Require optimistic concurrency through
`If-Match` or an explicit expected version.

#### `PATCH /api/v1/tenants/:tenantId/secret-groups/:secretGroupId/metadata`

Update non-secret metadata/tags without re-encrypting the payload.

#### `DELETE /api/v1/tenants/:tenantId/secret-groups/:secretGroupId`

Soft-delete initially, with an explicit retention/purge policy. Emit Git
deletion/tombstone event. Do not silently remove Git history; document
that Git may retain previous ciphertext in repository history.

#### `GET /api/v1/tenants/:tenantId/secret-groups/:secretGroupId/plaintext`

Implemented as a highly privileged endpoint. (`POST .../decrypt` was the
original suggested shape; the current implementation uses `GET .../plaintext`.)
Return plaintext only with a
dedicated scope and audit event. Prefer workload identity and
short-lived authorization.

### 6.3 Key lifecycle endpoints

#### `POST /api/v1/tenants/:tenantId/keys/rotate`

Create and activate a new KEK version.

Request:

``` json
{
  "reason": "scheduled-rotation"
}
```

Response `202` or `201`:

``` json
{
  "tenantId": "tenant-id",
  "previousActiveVersion": 1,
  "newActiveVersion": 2,
  "status": "ACTIVE",
  "rewrapRequired": true
}
```

This operation must be idempotent where possible. Require an idempotency
key to prevent accidental multiple rotations from client retries.

Semantics:

-   Create next version.
-   Make it active for new secret-group writes.
-   Mark old active version `DECRYPT_ONLY`.
-   Do not automatically claim that all existing groups have been
    rewrapped.
-   Emit audit event.
-   Optionally enqueue a rewrap job automatically, controlled by an
    explicit request option or service policy.

#### `POST /api/v1/tenants/:tenantId/rewrap`

Start an asynchronous rewrap job targeting the current active KEK
version.

Request:

``` json
{
  "targetKekVersion": 2,
  "includeRetainedVersions": true
}
```

The target must belong to the tenant and must be active or otherwise
explicitly approved as a wrapping target.

Response `202`:

``` json
{
  "jobId": "rotation-job-id",
  "tenantId": "tenant-id",
  "sourceVersions": [1],
  "targetKekVersion": 2,
  "status": "QUEUED"
}
```

Do not perform an unbounded tenant-wide scan and rewrap synchronously
inside the HTTP request.

#### `GET /api/v1/tenants/:tenantId/rewrap/:jobId`

Return job status:

``` json
{
  "jobId": "rotation-job-id",
  "tenantId": "tenant-id",
  "targetKekVersion": 2,
  "status": "RUNNING",
  "total": 1200,
  "processed": 840,
  "succeeded": 836,
  "failed": 4,
  "skipped": 0,
  "startedAt": "2026-01-01T12:00:00Z",
  "updatedAt": "2026-01-01T12:05:00Z"
}
```

Do not expose secret values or wrapped key bytes in job status.

#### `GET /api/v1/tenants/:tenantId/keys`

List key-version metadata and status.

#### `POST /api/v1/tenants/:tenantId/keys/:version/retire`

Retire/disable an old version only after checking no live or retained
records depend on it. Require a stronger administrative scope and
explicit confirmation. Destruction may be irreversible.

### 6.4 Git destination endpoints

Suggested endpoints:

-   `POST /api/v1/tenants/:tenantId/git-destinations`
-   `GET /api/v1/tenants/:tenantId/git-destinations`
-   `GET /api/v1/tenants/:tenantId/git-destinations/:destinationId`
-   `PATCH /api/v1/tenants/:tenantId/git-destinations/:destinationId`
-   `DELETE /api/v1/tenants/:tenantId/git-destinations/:destinationId`
-   `POST /api/v1/tenants/:tenantId/git-destinations/:destinationId/test`
-   `POST /api/v1/tenants/:tenantId/git-destinations/:destinationId/preview`
-   `POST /api/v1/tenants/:tenantId/git-destinations/:destinationId/dry-run`
-   `POST /api/v1/tenants/:tenantId/git-destinations/:destinationId/sync`
-   `GET /api/v1/tenants/:tenantId/git-destinations/:destinationId/sync-status`

Git destination creation should validate repository access and
branch/path configuration without exposing credentials.

### 6.5 API conventions

-   TLS required in production.
-   Authentication via Clavis-issued EdDSA bearer tokens from the built-in
    client-credentials registry; interactive OIDC/mTLS remain future
    extensions.
-   Authorization scopes must distinguish tenant administration, secret
    metadata read/write, plaintext read, key rotation, rewrap, key
    retirement and Git destination management.
-   Enforce tenant scoping in every repository query, not only in
    controller guards.
-   Use rate limits for plaintext reads, key operations and Git
    configuration tests.
-   Use idempotency keys for create, rotate and job-start operations.
-   Use optimistic concurrency for secret updates and rewrap.
-   Return `404` for resources outside the caller's authorized tenant
    where this avoids tenant enumeration.
-   Never put secret payloads in URLs or query strings.
-   Set response cache controls to prevent caching plaintext responses.
-   Add OpenAPI documentation and generated client schemas.

------------------------------------------------------------------------

### 6.6 Implemented endpoint catalog (current release)

The current implementation is intentionally small. It uses PostgreSQL as the
authoritative store, `PLATFORM_ROOT_KEY_FILE` for envelope encryption,
Clavis-issued EdDSA tokens from the built-in client-credentials registry for
authentication, and GitLab/GitHub as optional Git projections.
Interactive OIDC login flows, Vault/KMS providers, and Git-to-database import
remain future extensions.

All routes below are under `/api/v1` unless noted. Every route except health and
metrics requires `Authorization: Bearer <jwt>` and the listed scope.

| Method | Path | Scope | Purpose |
| --- | --- | --- | --- |
| GET | `/health/live` | public | Liveness |
| GET | `/health/ready` | public | Readiness |
| GET | `/metrics` | public | Prometheus metrics |
| POST | `/tenants` | `tenant:create` | Create tenant + initial KEK (`Idempotency-Key`) |
| GET | `/tenants/:tenantId` | `tenant:read` | Tenant metadata |
| PATCH | `/tenants/:tenantId` | `tenant:update` | Update name, metadata, Git path, status |
| POST | `/tenants/:tenantId/secret-groups` | `secret-group:create` | Encrypt and create a secret group |
| GET | `/tenants/:tenantId/secret-groups` | `secret-group:read-metadata` | List groups (`limit`, `offset`, `tag`) |
| GET | `/tenants/:tenantId/secret-groups/:secretGroupId` | `secret-group:read-metadata` | Group metadata |
| PUT | `/tenants/:tenantId/secret-groups/:secretGroupId` | `secret-group:update` | Replace payload (`If-Match`) |
| PATCH | `/tenants/:tenantId/secret-groups/:secretGroupId/metadata` | `secret-group:update` | Metadata-only update (`If-Match`) |
| DELETE | `/tenants/:tenantId/secret-groups/:secretGroupId` | `secret-group:delete` | Soft-delete |
| GET | `/tenants/:tenantId/secret-groups/:secretGroupId/plaintext` | `secret-group:read-plaintext` | Return decrypted key/value payload (`Cache-Control: no-store`) |
| POST | `/tenants/:tenantId/secret-groups/:secretGroupId/kubernetes-secret` | `secret-group:read-plaintext` | Render Kubernetes Secret from PostgreSQL |
| POST | `/render/kubernetes-secret` | `secret-group:read-plaintext` | Reverse-render from Git tenant + secret-group documents |
| POST | `/tenants/:tenantId/keys/rotate` | `tenant-key:rotate` | Create/activate a KEK version (`Idempotency-Key`) |
| GET | `/tenants/:tenantId/keys` | `tenant:read` | List key versions |
| POST | `/tenants/:tenantId/keys/:version/retire` | `tenant-key:retire` | Disable old key after reference checks |
| POST | `/tenants/:tenantId/rewrap` | `tenant-key:rewrap` | Queue rewrap job (`Idempotency-Key`) |
| GET | `/tenants/:tenantId/rewrap/:jobId` | `tenant-key:rewrap` | Rewrap progress |
| POST | `/tenants/:tenantId/git-destinations` | `git-destination:manage` | Create Git destination |
| GET | `/tenants/:tenantId/git-destinations` | `git-destination:manage` | List destinations |
| GET | `/tenants/:tenantId/git-destinations/:destinationId` | `git-destination:manage` | Destination metadata |
| PATCH | `/tenants/:tenantId/git-destinations/:destinationId` | `git-destination:manage` | Update destination |
| DELETE | `/tenants/:tenantId/git-destinations/:destinationId` | `git-destination:manage` | Delete destination |
| POST | `/tenants/:tenantId/git-destinations/:destinationId/test` | `git-destination:manage` | Test repository access |
| POST | `/tenants/:tenantId/git-destinations/:destinationId/preview` | `git-destination:manage` | Preview encrypted document for a group |
| POST | `/tenants/:tenantId/git-destinations/:destinationId/dry-run` | `git-destination:manage` | Alias for preview |
| POST | `/tenants/:tenantId/git-destinations/:destinationId/sync` | `git-destination:manage` | Queue manual sync |
| GET | `/tenants/:tenantId/git-destinations/:destinationId/sync-status` | `git-destination:manage` | Destination + outbox status |

#### Git projection layout

Each tenant may have one or more Git destinations. The destination owns the
repository URL, branch, credentials and `basePath`. The tenant owns
`syncLocation`, a directory relative to `basePath`. Each secret group owns
`syncLocation`, a path relative to the tenant directory.

```text
<basePath>/<tenant.syncLocation>/tenant.yaml
<basePath>/<tenant.syncLocation>/<secretGroup.syncLocation>.yaml
```

Defaults are `tenants/{{tenant.id}}` and `secret-groups/{{secretGroup.id}}`,
so a default projection is:

```text
clusters/prod/tenants/<tenantId>/tenant.yaml
clusters/prod/tenants/<tenantId>/secret-groups/<secretGroupId>.yaml
```

Tenant documents (`EncryptedTenant`) include the wrapped KEK versions needed by
the stateless reverse-render endpoint. Secret-group documents
(`EncryptedSecretGroup`) contain wrapped DEKs and ciphertext only. Deletions are
projected as tombstones by default or removed according to the destination
policy.

#### Interactive API documentation

Swagger UI is served at `/docs` and the OpenAPI JSON at `/docs-json`. The
OpenAPI document is also importable into Postman as a collection. The
authoritative implementation of the document lives in
`src/openapi/openapi.document.ts`.

## 7. Git synchronization design

### 7.1 Source of truth and direction

PostgreSQL is the authoritative source of truth. Git is an encrypted,
version-controlled projection.

The service writes encrypted documents to Git. Git changes must not
automatically overwrite the database in the first release. If
Git-to-service import is added later, it must be a separate
authenticated workflow with strict validation and conflict semantics.

Git receives only:

-   tenant and secret-group identifiers as approved;
-   non-sensitive metadata selected by the template;
-   encryption algorithm and format metadata;
-   KEK version/provider/key reference as approved;
-   wrapped DEK;
-   payload nonce, ciphertext and authentication tag.

Git must never receive:

-   plaintext secret values;
-   plaintext DEKs or KEKs;
-   KMS credentials;
-   Git access tokens;
-   database credentials.

### 7.2 Document envelope

Define a stable internal export DTO, independent of the database entity:

``` json
{
  "apiVersion": "secrets.example.io/v1",
  "kind": "EncryptedSecretGroup",
  "metadata": {
    "tenantId": "tenant-id",
    "secretGroupId": "secret-group-id",
    "name": "database-credentials",
    "payloadVersion": 3,
    "createdAt": "2026-01-01T12:00:00Z",
    "updatedAt": "2026-01-01T12:00:00Z",
    "tags": ["production"]
  },
  "encryption": {
    "formatVersion": 1,
    "payloadAlgorithm": "AES-256-GCM",
    "keyProvider": "platform",
    "keyId": "tenant-key-reference",
    "kekVersion": 2,
    "wrappedDek": "base64...",
    "nonce": "base64...",
    "authTag": "base64..."
  },
  "data": "base64-ciphertext"
}
```

The exact fields are configurable in the output template, but the
internal DTO must be validated before rendering.

Avoid putting provider-specific secrets or private key material in the
document. `keyId` should be a non-secret identifier, not a credential.

### 7.3 Template system

Allow each Git destination to select a JSON or YAML output template.
Templates may reference an allowlisted export DTO, for example:

``` text
{{ metadata.tenantId }}
{{ metadata.secretGroupId }}
{{ metadata.name }}
{{ encryption.kekVersion }}
{{ encryption.wrappedDek }}
{{ data }}
```

Implementation requirements:

-   Use a well-maintained logic-less or restricted template engine.
-   Disable arbitrary code execution, filesystem access, environment
    access, dynamic imports and network access.
-   Do not expose NestJS entities, request objects, process environment
    or credentials to templates.
-   Expose only an explicit, validated DTO.
-   Support JSON and YAML serialization safely. Prefer constructing a
    structured object and serializing it over interpolating unescaped
    strings into raw JSON/YAML.
-   Validate rendered output by parsing it back as JSON/YAML before
    committing.
-   Enforce maximum template size, rendered document size and render
    duration.
-   Version templates or persist the template snapshot used for each
    sync event so a queued event is deterministic.
-   Provide a dry-run/preview endpoint that returns encrypted output
    only.
-   Include a schema version in every exported document.

Templates must not be able to omit required encryption fields if the
document is expected to be consumable by the downstream controller.
Define required fields and validate after rendering.

### 7.4 File path strategy

Provide a configurable path pattern, for example:

``` text
tenants/<tenantId>/secret-groups/<secretGroupId>.yaml
```

Do not use tenant-controlled names directly as filesystem paths without
normalization. Reject `..`, absolute paths, path separators where not
allowed, control characters and path traversal attempts. Prefer
immutable IDs in paths; names can change without moving the canonical
file.

### 7.5 GitHub and GitLab adapters

Define an interface:

``` typescript
interface GitProvider {
  testConnection(destination: GitDestinationConfig): Promise<ConnectionTestResult>;
  getFile(
    destination: GitDestinationConfig,
    path: string,
    ref: string,
  ): Promise<RemoteFile | null>;
  writeFile(input: WriteFileInput): Promise<WriteFileResult>;
  deleteFile(input: DeleteFileInput): Promise<DeleteFileResult>;
  createPullRequest?(input: PullRequestInput): Promise<PullRequestResult>;
  createMergeRequest?(input: MergeRequestInput): Promise<MergeRequestResult>;
}
```

Implement `GitHubProvider` and `GitLabProvider` separately. Keep
provider-specific API details out of domain services.

For every write:

1.  Determine the target path and branch.
2.  Read current remote file state or use the provider's concurrency
    mechanism.
3.  Compare content/version to avoid unnecessary commits.
4.  Commit with a stable, non-sensitive message.
5.  Handle branch updates and concurrent changes safely.
6.  Record provider commit SHA/URL and sync result.

Support direct commit initially if required, but strongly consider
pull/merge request mode for customer-controlled repositories. Do not
force-push or rewrite repository history.

### 7.6 Git sync ordering and idempotency

Multiple updates to one secret group can be queued quickly. The worker
must not allow an older event to overwrite a newer payload version.

Use the event's aggregate ID and payload version:

-   Before writing, load the latest committed database state for that
    secret group.
-   Render the latest state rather than blindly writing stale event
    payload.
-   If the remote projection already represents the same or a newer
    version, mark the event complete.
-   Serialize writes per destination/path using a database lease or
    advisory lock.
-   Coalesce pending events for the same secret group where safe.
-   Use idempotent commit content and deterministic paths.

A successful database update must not depend on Git being available. Git
failure leaves the database update committed and the outbox event
pending/retryable.

### 7.7 Deletion behavior

Define whether deletion writes a tombstone document or deletes the file.
Recommended initial behavior:

-   Soft-delete in database.
-   Write a tombstone or delete the current file according to
    destination policy.
-   Explain that old ciphertext may remain in Git history, forks, caches
    and clones.
-   Never claim that deleting the current Git file erases historical
    copies.

------------------------------------------------------------------------

## 8. Rotation job design

### 8.1 Rotation job model

Suggested table:

``` text
KeyRotationJob
- id
- tenant_id
- target_kek_version
- source_versions (JSONB or normalized)
- status: QUEUED | RUNNING | COMPLETED | COMPLETED_WITH_ERRORS | FAILED | CANCELLED
- total
- processed
- succeeded
- failed
- skipped
- cursor (optional)
- created_at
- started_at
- completed_at
- last_error_summary
- created_by
```

Track per-record work in a separate job-item table if detailed retry,
diagnosis and resumption are needed.

### 8.2 Worker algorithm

1.  Claim a queued job using a database row lock/lease.
2.  Identify secret groups belonging to the tenant whose wrapped DEK
    references a KEK version other than the target.
3.  Process in bounded batches.
4.  Claim work using `FOR UPDATE SKIP LOCKED` or an equivalent safe
    leasing strategy.
5.  For each item:
    -   reload current row;
    -   skip if already at target version;
    -   skip/reconcile if payload version changed since selection;
    -   unwrap with the referenced old key version;
    -   wrap with target key version;
    -   update using optimistic concurrency;
    -   record result.
6.  Retry transient provider/database failures with exponential backoff
    and jitter.
7.  Mark permanent failures for operator review; do not loop forever.
8.  Recalculate progress from durable job-item state.
9.  Complete only when no eligible pending items remain and all failures
    have a final status.

A worker crash must not lose progress. Leases must expire and be
reclaimable.

### 8.3 Concurrency with secret updates

A secret update always uses the currently active KEK version and creates
a new DEK. A concurrent rewrap may be operating on an older row.

Use row version/optimistic concurrency:

-   If rewrap wins first, the secret update reads the latest row and
    writes a new payload using the active KEK.
-   If secret update wins first, rewrap detects the changed row/version
    and retries or marks the old work item superseded.
-   Never write an old wrapped DEK over a newer payload.

### 8.4 Key retirement gate

Before retiring an old KEK version, verify:

-   no active secret group references it;
-   no retained secret-group version references it;
-   no pending outbox/Git projection requires a document that still
    references it, if Git consumers need old-key decryption;
-   no backup/restore retention policy requires it;
-   no legal or operational retention requirement prevents destruction;
-   a recovery/restore test has been completed.

Git documents may intentionally retain historical wrapped DEKs. Decide
whether old key versions must remain available to decrypt historical Git
snapshots. If old versions are disabled, old Git commits may become
undecryptable. This is a product and retention decision, not just a
database cleanup detail.

------------------------------------------------------------------------

## 9. PostgreSQL persistence and consistency

### 9.1 Database requirements

-   PostgreSQL 15+ recommended (confirm exact supported version during
    implementation).
-   TLS for database connections in production.
-   Connection pooling with bounded pool sizes.
-   Migrations versioned and run as a deployment step or a single
    elected migrator, not independently by every replica at startup.
-   Use UUID/ULID primary keys.
-   Use `JSONB` only for genuinely flexible metadata/configuration; use
    typed columns for security-critical fields.
-   Encrypt database backups and restrict restore access.
-   Define backup retention and point-in-time recovery.
-   Do not log SQL bind parameters for secret payload writes.

### 9.2 Tenant isolation

-   Every tenant-owned table includes `tenant_id`.
-   Every query is tenant-scoped.
-   Use composite foreign keys where practical to prevent cross-tenant
    references.
-   Consider PostgreSQL row-level security as defense in depth, but do
    not rely on it as the only tenant isolation mechanism.
-   Database application role should have least privilege.
-   Separate migration/admin credentials from runtime credentials.

### 9.3 Transactions

Use transactions for:

-   tenant creation plus initial key-version record;
-   secret-group write plus outbox event;
-   key activation plus tenant active-version update;
-   rewrap update plus audit/job-item update;
-   Git destination changes plus relevant sync events.

Never hold a database transaction open while waiting on remote KMS or
Git network calls. Use a prepare/call/commit pattern with optimistic
concurrency and idempotent recovery.

------------------------------------------------------------------------

## 10. Security requirements

Security is a first-class product requirement.

### 10.1 Key protection

-   No plaintext KEK persisted in PostgreSQL.
-   No KEK or DEK in application logs, traces, metrics, exception
    messages or audit payloads.
-   No key material in environment dumps or diagnostic endpoints.
-   Production root keys should be supplied via KMS/HSM or protected
    secret mounts.
-   Restrict key-provider IAM/service permissions to required
    operations.
-   Separate key administration permissions from secret CRUD
    permissions.
-   Support key version status and explicit decryption cutoff.
-   Audit every unwrap, wrap, rewrap, disable and retire operation,
    without recording key bytes.

### 10.2 Plaintext handling

-   Plaintext exists only in authorized process memory and authorized
    API responses.
-   TLS required between clients and service.
-   Disable request-body logging for secret endpoints.
-   Disable APM capture of secret request/response bodies.
-   Avoid plaintext in exception messages.
-   Set `Cache-Control: no-store` on plaintext responses.
-   Do not include plaintext in queue messages or outbox events.
-   Do not write plaintext to temporary files.
-   Keep secret-bearing buffers short-lived and clear buffers where
    practical. Note that JavaScript strings are immutable and
    garbage-collected; perfect zeroization cannot be guaranteed in
    Node.js. Minimize copies and consider native/Buffer-based crypto
    handling.

### 10.3 Authentication and authorization

At minimum define scopes:

-   `tenant:create`
-   `tenant:read`
-   `tenant:update`
-   `secret-group:create`
-   `secret-group:read-metadata`
-   `secret-group:update`
-   `secret-group:delete`
-   `secret-group:read-plaintext`
-   `tenant-key:rotate`
-   `tenant-key:rewrap`
-   `tenant-key:retire`
-   `git-destination:manage`
-   `audit:read`

Use workload identities for internal controllers/workers. A tenant ID
supplied by the caller is not proof of authorization.

### 10.4 Cryptographic format safety

-   Include an encryption format version.
-   Validate algorithm identifiers against an allowlist.
-   Reject unsupported versions and algorithms safely.
-   Validate ciphertext, nonce, tag and wrapped-DEK lengths.
-   Use authenticated encryption.
-   Bind ciphertext to tenant/resource/version using AAD.
-   Prevent downgrade to weaker algorithms.
-   Do not trust key IDs or tenant IDs from Git documents without
    matching them to authorized database records.
-   Add tests for tampering, cross-tenant ciphertext substitution and
    AAD mismatch.

### 10.5 Audit trail

Audit at least:

-   tenant create/update/suspend/delete;
-   secret-group create/update/delete;
-   plaintext reads;
-   key generation, activation, rotation, rewrap
    start/completion/failure and retirement;
-   Git destination create/update/test/delete;
-   authorization failures for sensitive operations.

Audit records should include actor identity, tenant ID, resource ID,
operation, timestamp, request/correlation ID, result and safe metadata.
They must not contain plaintext, ciphertext payloads, wrapped DEKs,
credentials or key material.

Consider making audit records append-only and exporting them to a
separate durable security logging system.

------------------------------------------------------------------------

## 11. Docker and runtime requirements

### 11.1 Deliverables

The repository must include:

-   production `Dockerfile` using a multi-stage build;
-   `.dockerignore`;
-   non-root runtime user;
-   pinned dependencies and lockfile;
-   health and readiness endpoints;
-   database migration command;
-   environment-variable configuration validation;
-   structured JSON logging;
-   graceful shutdown;
-   container image build instructions;
-   local `docker-compose.yml` for service + PostgreSQL;
-   example environment file containing placeholders only;
-   SBOM and image vulnerability scan in CI where available.

### 11.2 Docker image expectations

-   Build a production-only image; do not ship development dependencies
    unless required.
-   Run as a non-root UID.
-   Use a minimal supported Node.js LTS base image.
-   Do not bake secrets, certificates, root keys or Git credentials into
    image layers.
-   Support read-only root filesystem where practical.
-   Drop Linux capabilities and use an appropriate seccomp profile.
-   Set resource requests/limits in deployment examples.
-   Handle SIGTERM and stop accepting new work before shutting down
    workers.
-   Do not run database migrations concurrently in every replica.
-   Expose only the configured HTTP port.
-   Use a dedicated runtime database role.

### 11.3 Configuration

Example configuration (names may be refined):

``` dotenv
NODE_ENV=production
PORT=3000
ROLE=all

# Use DATABASE_URL or DATABASE_HOST/DATABASE_PORT/DATABASE_USERNAME/
# DATABASE_PASSWORD/DATABASE_DBNAME. DATABASE_URL takes precedence.
DATABASE_URL=postgresql://secret_service:replace-me@postgres:5432/secret_service
DATABASE_SSL=true
DATABASE_POOL_MAX=20

PLATFORM_ROOT_KEY_FILE=/run/secrets/platform-root-key
TOKEN_SIGNING_KEY_FILE=/run/secrets/token-signing-key
# TOKEN_PUBLIC_KEY_FILE=/run/secrets/token-public-key
# CLIENT_ACCESS_TOKEN_TTL_SECONDS=900

GIT_CREDENTIAL_ENCRYPTION_KEY_FILE=/run/secrets/git-credential-key

OUTBOX_POLL_INTERVAL_MS=1000
OUTBOX_BATCH_SIZE=50
WORKER_CONCURRENCY=10
ROTATION_BATCH_SIZE=100
ROTATION_MAX_ATTEMPTS=10

LOG_LEVEL=info
```

Validate configuration at startup. Fail closed if required key or JWT
configuration is missing or malformed. Never log secret configuration
values.

### 11.4 Container health endpoints

-   `GET /health/live`: process is alive; should not require
    database/KMS/Git availability.
-   `GET /health/ready`: service can accept its assigned role's work;
    verify PostgreSQL and that required key files are readable.
-   `GET /health/dependencies`: authenticated operational endpoint with
    sanitized dependency status, if needed.

A temporary Git outage should not necessarily make the API unready if
database writes can still be accepted and outbox events retained.
Readiness should reflect the role and dependencies essential to that
role.

------------------------------------------------------------------------

## 12. Observability and operations

### 12.1 Metrics

Expose Prometheus-compatible metrics, including:

-   HTTP request count, latency and error rate by route/status (never by
    secret values).
-   Database pool utilization and query latency.
-   Key-provider operation count, latency and error rate by
    operation/provider.
-   Active KEK version per tenant only if cardinality is controlled;
    otherwise use aggregate metrics and logs.
-   Outbox pending count and oldest-event age.
-   Git sync success/failure/retry count and latency by provider.
-   Rotation jobs by status.
-   Rotation items processed/succeeded/failed.
-   Rewrap throughput and provider throttling.
-   Secret-group create/update counts.

Do not use tenant IDs, secret names or other unbounded identifiers as
Prometheus labels. Put those in access-controlled logs/traces where
appropriate.

### 12.2 Logs

Use structured logs with:

-   timestamp;
-   level;
-   service/version;
-   request ID;
-   trace ID;
-   actor ID;
-   tenant ID where safe;
-   operation;
-   resource ID;
-   outcome;
-   error code.

Redact request bodies on all secret-bearing endpoints. Test redaction in
automated tests.

### 12.3 Alerts

Recommended alerts:

-   key-provider failures above threshold;
-   unexpected unwrap failures;
-   outbox age above service-level objective;
-   Git sync backlog growing;
-   rotation job stalled;
-   repeated rewrap failures for a tenant;
-   old KEK version still referenced beyond rotation objective;
-   database pool exhaustion;
-   authentication/authorization anomaly;
-   repeated plaintext read failures or unusual read volume.

------------------------------------------------------------------------

## 13. Reliability, retries and failure semantics

  -----------------------------------------------------------------------
  Failure                             Expected behavior
  ----------------------------------- -----------------------------------
  PostgreSQL unavailable              API writes fail safely; no success
                                      response without committed state.

  KMS/key provider unavailable during Do not persist a partially
  create/update                       encrypted record. Return retryable
                                      error.

  KMS unavailable during decrypt      Fail closed; do not return partial
                                      data.

  Git provider unavailable            Database operation succeeds; outbox
                                      remains retryable.

  Git credential invalid              Mark destination error, preserve
                                      events, alert operator.

  Worker crashes                      Lease expires; another worker
                                      retries.

  Duplicate outbox event              Idempotent processing; no duplicate
                                      destructive effect.

  Concurrent secret update and rewrap Optimistic concurrency prevents
                                      stale overwrite.

  Old KEK disabled prematurely        Affected records fail closed;
                                      surface explicit operational error.

  Template invalid                    Do not commit malformed output;
                                      mark sync failure and retain
                                      retry/diagnostic data without
                                      secrets.

  Git branch changed concurrently     Re-read remote state and retry
                                      safely; never force-push.
  -----------------------------------------------------------------------

Use exponential backoff with jitter and bounded retries. Distinguish
transient from permanent errors. Provide a manual retry mechanism for
dead-lettered events/jobs.

------------------------------------------------------------------------

## 14. Suggested PostgreSQL tables

Minimum tables:

1.  `tenants`
2.  `tenant_key_versions`
3.  `secret_groups`
4.  `git_destinations`
5.  `git_credentials` (only if credentials are stored locally; encrypted
    independently)
6.  `outbox_events`
7.  `key_rotation_jobs`
8.  `key_rotation_job_items` (recommended)
9.  `audit_events`

Optional tables:

-   `secret_group_versions` if retaining historical payload versions;
-   `git_sync_attempts` for detailed provider results;
-   `idempotency_records`;
-   `tenant_memberships` if the service owns user-to-tenant
    authorization.

Use database migrations and document indexes. Important indexes include:

-   `secret_groups(tenant_id, id)`;
-   `secret_groups(tenant_id, name)`;
-   `secret_groups(tenant_id, kek_version)`;
-   `tenant_key_versions(tenant_id, version)` unique;
-   `outbox_events(status, available_at, created_at)`;
-   `outbox_events(aggregate_type, aggregate_id, created_at)`;
-   `key_rotation_jobs(tenant_id, created_at)`;
-   `key_rotation_job_items(job_id, status)`.

------------------------------------------------------------------------

## 15. NestJS implementation guidance

### 15.1 Suggested repository layout

``` text
src/
  main.ts
  app.module.ts
  common/
    config/
    decorators/
    guards/
    interceptors/
    filters/
    logging/
    validation/
  auth/
  tenants/
    tenants.module.ts
    tenants.controller.ts
    tenants.service.ts
    tenants.repository.ts
    dto/
  key-management/
    key-management.module.ts
    key-management.service.ts
    key-version.repository.ts
    providers/
      key-encryption-provider.interface.ts
      local-wrapped.provider.ts
  crypto/
    crypto.module.ts
    payload-crypto.service.ts
    aad.service.ts
  secret-groups/
    secret-groups.module.ts
    secret-groups.controller.ts
    secret-groups.service.ts
    secret-groups.repository.ts
    dto/
  git-destinations/
  git-sync/
    providers/
      git-provider.interface.ts
      github.provider.ts
      gitlab.provider.ts
    template/
    git-sync.worker.ts
  outbox/
  rotation/
    rotation.controller.ts
    rotation.service.ts
    rotation.worker.ts
  audit/
  health/
  metrics/
  database/
    migrations/
    entities/
test/
  unit/
  integration/
  e2e/
```

### 15.2 Key provider interface

Use an interface that separates tenant key lifecycle from payload
encryption:

``` typescript
export interface KeyEncryptionProvider {
  createTenantKey(input: {
    tenantId: string;
    version: number;
  }): Promise<CreatedTenantKey>;

  wrapDataKey(input: {
    tenantId: string;
    kekVersion: number;
    plaintextDek: Buffer;
  }): Promise<WrappedDataKey>;

  unwrapDataKey(input: {
    tenantId: string;
    kekVersion: number;
    wrappedDek: Buffer;
  }): Promise<Buffer>;

  rewrapDataKey(input: {
    tenantId: string;
    fromKekVersion: number;
    toKekVersion: number;
    wrappedDek: Buffer;
  }): Promise<WrappedDataKey>;

  disableTenantKey(input: {
    tenantId: string;
    version: number;
  }): Promise<void>;
}
```

`CreatedTenantKey` should contain only protected key material/provider
references and metadata. It must not expose a long-lived plaintext KEK
to application code.

For providers with native rewrap support, implement `rewrapDataKey`
natively. For providers without it, implement the operation inside a
trusted service boundary: unwrap the DEK in memory, immediately wrap it
with the destination version, and clear the buffer. Do not send
plaintext DEKs to clients or queue messages.

### 15.3 Payload crypto interface

``` typescript
export interface PayloadCryptoService {
  encrypt(input: {
    tenantId: string;
    secretGroupId: string;
    payloadVersion: number;
    kekVersion: number;
    payload: Record<string, unknown>;
  }): Promise<EncryptedPayload>;

  decrypt(input: {
    tenantId: string;
    secretGroupId: string;
    payloadVersion: number;
    encryptedPayload: EncryptedPayload;
  }): Promise<Record<string, unknown>>;
}
```

The implementation should:

-   generate a fresh DEK per payload write;
-   serialize and encrypt the full object;
-   use AES-GCM and canonical AAD;
-   wrap the DEK using the selected tenant KEK version;
-   validate the decrypted JSON shape;
-   never log input/output payloads.

### 15.4 Persistence approach

Choose one ORM/query layer and use it consistently. TypeORM or Prisma
are both reasonable. Use explicit transactions and parameterized
queries. For `SKIP LOCKED` worker claiming and advanced concurrency, raw
SQL may be appropriate behind repository methods.

Avoid putting encryption logic in ORM entity hooks. Encryption should be
explicit in application services so transaction boundaries, error
handling and key-version selection remain understandable.

------------------------------------------------------------------------

## 16. Testing strategy and acceptance criteria

### 16.1 Cryptography tests

-   AES-GCM round-trip succeeds.
-   Tampered ciphertext fails authentication.
-   Tampered tag fails authentication.
-   Wrong nonce fails.
-   Wrong tenant AAD fails.
-   Wrong secret-group ID AAD fails.
-   Wrong payload version AAD fails.
-   Unsupported algorithm/format version is rejected.
-   DEK and nonce sizes are validated.
-   Plaintext DEKs are never persisted.
-   Different writes generate different DEKs and nonces.

### 16.2 Tenant isolation tests

-   Tenant A cannot read, update, delete, decrypt or rewrap Tenant B's
    records.
-   Cross-tenant IDs in requests do not bypass authorization.
-   Git destination from one tenant cannot be used by another.
-   A wrapped DEK cannot be substituted across tenants because AAD and
    key-provider context bind it.

### 16.3 Rotation tests

-   Tenant creation creates KEK version 1.
-   Rotation creates version 2 and activates it.
-   New secret groups use version 2 immediately after activation.
-   Existing groups remain decryptable using version 1 while it is
    decrypt-only.
-   Rewrap changes wrapped DEK and key version only.
-   Payload ciphertext, nonce, tag and payload version remain unchanged
    during rewrap.
-   Rewrap is idempotent.
-   Rewrap can resume after worker crash.
-   Concurrent payload update cannot be overwritten by rewrap.
-   Failed items can be retried.
-   Old key retirement is blocked while references remain.
-   Rotation of one tenant does not affect another tenant.

### 16.4 Git sync tests

-   Git sync receives encrypted DTO only.
-   Templates cannot access process environment or arbitrary code
    execution.
-   Invalid JSON/YAML output is rejected.
-   Repository path traversal is rejected.
-   Duplicate events are idempotent.
-   Older event cannot overwrite a newer payload version.
-   Git outage does not roll back a committed secret-group update.
-   Invalid credentials do not leak in logs.
-   Concurrent remote edits are handled without force-push.
-   Deleted secret group follows configured tombstone/delete policy.

### 16.5 API and operational tests

-   Authentication and scope checks on every endpoint.
-   Idempotency behavior for create/rotate/rewrap.
-   Pagination and rate limiting.
-   Health/readiness behavior under dependency failures.
-   Graceful shutdown with in-flight work.
-   Multiple worker replicas safely claim distinct jobs.
-   Database migration and restore test.
-   Docker image runs as non-root.
-   Container starts with a read-only filesystem where supported.
-   No secrets appear in logs, traces, metrics or error responses.

### 16.6 Definition of done

The first production-capable release is complete when:

1.  A tenant can be created with KEK version 1.
2.  A secret group can be created, updated, listed and deleted.
3.  The full key-value payload is encrypted with a per-secret-group DEK.
4.  The DEK is wrapped by the tenant's active KEK.
5.  No plaintext KEK is stored in PostgreSQL.
6.  A tenant can rotate from KEK v1 to v2 without interrupting API
    availability.
7.  A durable asynchronous job can rewrap every applicable DEK.
8.  Rewrap does not change payload ciphertext or trigger unnecessary
    Kubernetes Secret updates downstream.
9.  GitHub and GitLab destinations can receive rendered encrypted
    documents.
10. Git sync is durable, retryable and safe under horizontal scaling.
11. The service runs from a production Docker image.
12. Authentication, tenant isolation, audit, metrics and operational
    health checks are implemented.
13. Automated tests cover the security and concurrency cases above.

------------------------------------------------------------------------

## 17. Implementation phases

Implement incrementally. Do not build Git integration and key rotation
before the cryptographic and persistence foundations are correct.

### Phase 0 --- Project foundation

-   Create NestJS project and module layout.
-   Add configuration validation, logging redaction and request IDs.
-   Add PostgreSQL connection and migration framework.
-   Add Dockerfile, `.dockerignore` and local Compose setup.
-   Add health endpoints and CI checks.

**Exit criteria:** Service starts locally and in Docker, connects to
PostgreSQL, applies migrations and runs as non-root.

### Phase 1 --- Cryptographic core

-   Define versioned encrypted-payload DTO.
-   Implement AES-256-GCM payload encryption/decryption.
-   Implement canonical AAD.
-   Define `KeyEncryptionProvider`.
-   Implement a development provider protected by an externally supplied
    root key.
-   Add comprehensive cryptography tests.
-   Ensure no plaintext key material is persisted or logged.

**Exit criteria:** Unit/integration tests prove authenticated
encryption, context binding and protected key persistence.

### Phase 2 --- Tenants and secret groups

-   Implement tenant creation and initial KEK version.
-   Implement secret-group create/read-metadata/update/delete.
-   Implement per-payload DEK generation and wrapping.
-   Implement tenant-scoped authorization and audit events.
-   Add optimistic concurrency and idempotency.

**Exit criteria:** Full CRUD works; tenant isolation and encryption
tests pass.

### Phase 3 --- Key rotation and rewrap

-   Implement key version state transitions.
-   Implement rotate endpoint.
-   Implement durable rotation jobs and job items.
-   Implement worker leasing, batching, retries and progress endpoint.
-   Implement rewrap and retirement safety checks.
-   Test multiple worker replicas and concurrent updates.

**Exit criteria:** A tenant with a large synthetic dataset can rotate
and rewrap without service downtime or payload re-encryption.

### Phase 4 --- Git synchronization

-   Implement Git destination model and credential protection.
-   Implement Git provider interface.
-   Implement GitHub adapter.
-   Implement GitLab adapter.
-   Implement restricted template engine and export DTO.
-   Implement transactional outbox and sync worker.
-   Implement ordering, coalescing, idempotency and retry handling.
-   Add dry-run and connection-test endpoints.

**Exit criteria:** Secret-group changes produce correct encrypted Git
documents, with durable retries and no plaintext leakage.

### Phase 5 --- Production hardening

-   Add production KMS/HSM adapter(s).
-   Add OIDC/mTLS service identity integration.
-   Add rate limiting and stronger operational controls.
-   Add dashboards and alerts.
-   Add backup/restore and key-recovery runbooks.
-   Add security review, dependency scanning, SBOM and image scanning.
-   Run load, soak and failure-injection tests.

**Exit criteria:** Deployment, recovery, key rotation, incident response
and operational ownership are documented and tested.

------------------------------------------------------------------------

## 18. Load and scale testing

Test with representative data and realistic KMS latency/quotas.

Suggested test profiles:

-   1,000 tenants × 10 secret groups = 10,000 groups.
-   10,000 tenants × 20 secret groups = 200,000 groups.
-   Multiple concurrent secret updates during tenant-wide rewrap.
-   Multiple tenants rotating concurrently.
-   Git provider throttling and outages.
-   KMS throttling and transient failures.
-   Worker restarts during a rotation.
-   PostgreSQL failover during outbox processing.

Measure:

-   API p50/p95/p99 latency;
-   encryption/decryption latency;
-   key-provider latency and throughput;
-   rewrap throughput;
-   database CPU, I/O and connection pool use;
-   outbox age and backlog;
-   Git commit throughput and provider rate-limit behavior;
-   recovery time after worker failure.

Do not promise a fixed number of rewraps per second until tested against
the selected provider and its quotas. Rewrapping 10,000 DEKs is
generally much less work than decrypting and re-encrypting 10,000
payloads, but provider API limits and Git update volume may dominate.

------------------------------------------------------------------------

## 19. Operational runbooks required before production

Create runbooks for:

1.  Scheduled tenant KEK rotation.
2.  Emergency suspected KEK compromise.
3.  KMS/provider outage.
4.  Rewrap job stalled or partially failed.
5.  Git credentials expired or revoked.
6.  Git repository/branch unavailable.
7.  PostgreSQL outage and restore.
8.  Lost platform root key or KMS key access.
9.  Tenant suspension and deletion.
10. Key-version retirement and destruction.

Each runbook must state: - who is authorized to act; - exact
API/operational steps; - expected availability impact; -
rollback/recovery options; - verification steps; - audit evidence
required.

For emergency compromise, distinguish containment from migration. Revoke
compromised access first when appropriate, assess whether old ciphertext
and key material were copied, and determine whether DEKs or actual
credentials must be rotated. A rewrap job alone does not invalidate
previously exfiltrated ciphertext.

------------------------------------------------------------------------

## 20. Key design decisions to keep explicit

These decisions should be settled before implementation rather than left
to individual agents:

1.  **KEK storage/provider:** KMS/HSM preferred; otherwise KEK must be
    wrapped under a separately protected platform root key. Never store
    plaintext KEKs in PostgreSQL.
2.  **DEK granularity:** one DEK per complete secret-group payload.
3.  **Payload updates:** generate a fresh DEK and nonce for each new
    payload version.
4.  **Rotation semantics:** rotate creates/activates a KEK version;
    rewrap is a separate asynchronous operation.
5.  **Queue semantics:** PostgreSQL transactional outbox and durable
    worker leases, not an in-memory-only queue.
6.  **Git direction:** database to Git only in v1.
7.  **Git credentials:** separately protected from tenant secret
    encryption keys.
8.  **Template security:** restricted templates over an allowlisted
    export DTO; no arbitrary code execution.
9.  **Historical versions:** decide retention and whether old Git
    snapshots must remain decryptable before retiring old KEKs.
10. **Compromise response:** distinguish KEK rotation, DEK rotation and
    actual credential rotation.
11. **Plaintext API:** define exactly which workload identities may
    retrieve plaintext; metadata access must not imply plaintext access.
12. **Tenant isolation:** enforce in service authorization and database
    query boundaries.

------------------------------------------------------------------------

## 21. Recommended initial technology choices

  -----------------------------------------------------------------------
  Concern                             Initial choice
  ----------------------------------- -----------------------------------
  Runtime                             Node.js LTS + TypeScript

  Framework                           NestJS

  Database                            PostgreSQL

  ORM                                 TypeORM or Prisma; choose one

  Payload crypto                      Node.js `crypto`, AES-256-GCM

  Key provider                        Interface first; protected local
                                      provider for development; KMS/HSM
                                      adapter for production

  Durable work                        PostgreSQL transactional outbox +
                                      `SKIP LOCKED` worker leasing

  Git clients                         GitHub and GitLab provider adapters

  Template rendering                  Restricted logic-less template
                                      engine plus structured JSON/YAML
                                      serialization

  API docs                            OpenAPI/Swagger

  Metrics                             Prometheus

  Logging                             Structured JSON with mandatory
                                      redaction

  Packaging                           Multi-stage Docker image, non-root

  Tests                               Jest plus PostgreSQL-backed
                                      integration/e2e tests
  -----------------------------------------------------------------------

This table is a starting point, not permission to weaken security for
implementation convenience. In particular, a local development key
provider must be clearly marked as unsuitable for production unless its
root-key protection and operational controls have been reviewed.

------------------------------------------------------------------------

## 22. Final architectural principle

The service must keep three lifecycles independent:

1.  **Secret payload lifecycle:** create/update/delete a secret group's
    actual key-value data.
2.  **Key lifecycle:** create, activate, rewrap, disable and retire
    tenant KEK versions.
3.  **Projection lifecycle:** synchronize the latest encrypted state to
    Git destinations.

A Git outage must not prevent a secret update from being committed to
PostgreSQL. A KEK rewrap must not require payload re-encryption. A
metadata update must not require changing the DEK. A worker restart must
not lose work. A tenant must never be able to access another tenant's
data or keys.

These invariants should guide the implementation and be encoded in
automated tests.
