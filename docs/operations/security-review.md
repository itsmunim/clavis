# Security review checklist

## Identity and access

- [ ] The JWT signing secret is random, >=32 bytes, mounted from a file, and
      rotated on a schedule.
- [ ] Tokens carry least-privilege `scopes` and explicit `tenants`; `["*"]` is
      reserved for platform operators.
- [ ] Rate limiting is enabled at the service or ingress; distributed
      deployments use an external limiter because the built-in limiter is
      per-process.
- [ ] Audit logs are shipped off-host and protected from modification.

## Key management

- [ ] `PLATFORM_ROOT_KEY_FILE` is mounted read-only, never in images/Git, and
      backed up separately from PostgreSQL.
- [ ] Platform root keys are mounted read-only, backed up separately from
      PostgreSQL, and never committed or baked into images.
- [ ] Old key versions remain `DECRYPT_ONLY` until rewrap and retention
      requirements are satisfied; retirement requires `confirm=true`.
- [ ] Rewrap workers use leases and retries; failed jobs are investigated, not
      silently ignored.

## Data protection

- [ ] Plaintext payloads, DEKs, KEKs, and Git tokens are never
      logged, returned by APIs, or projected to Git.
- [ ] `GIT_CREDENTIAL_ENCRYPTION_KEY_FILE` is separate from the platform root key
      and mounted read-only.
- [ ] PostgreSQL backups are encrypted and access-controlled; PITR is tested.
- [ ] Render endpoints return `Cache-Control: no-store` and are not cached by
      ingress/proxies.

## Git sync

- [ ] Destination tokens are scoped to the minimum repository and permissions.
- [ ] Destination branches and credentials allow direct commits from Clavis;
      pull-request/merge-request sync workflows are not supported.
- [ ] Path templates are restricted; base paths and sync locations reject
      traversal and absolute paths.
- [ ] Hard deletion is understood as irreversible: tenant/secret-group deletes
      purge PostgreSQL rows and current-branch Git files; backups and Git history
      retain encrypted copies until expiry, and audit records are kept.
- [ ] Decrypt-only limitations (no database lookup, stale projections during
      partitions/pending sync, previously fetched documents/Git history) are
      accepted or callers use the database-backed API directly.
- [ ] Remote content is treated as untrusted and validated before write.

## Supply chain and operations

- [ ] CI runs lint, typecheck, unit/integration tests, dependency audit, image
      vulnerability scan, and SBOM generation.
- [ ] Images run as non-root with a read-only root filesystem where possible.
- [ ] Backups, restore drills, rotation drills, and incident runbooks are
      exercised.
