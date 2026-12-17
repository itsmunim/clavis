# Runbook: key rotation and rewrap

## When to use

- Scheduled KEK rotation.
- Suspected tenant KEK exposure.
- Preparing to retire an old key version.

## Preconditions

- The tenant is `ACTIVE`.
- A current backup/PITR snapshot exists for PostgreSQL.
- The platform root key is available and `/health/ready` succeeds for the
  API/worker.
- Run during a low-write window when rewrapping large tenants.

## Rotate

```sh
curl -fsS -X POST "$BASE_URL/api/v1/tenants/$TENANT_ID/keys/rotate" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Idempotency-Key: rotate-$(date +%s)" \
  -H 'Content-Type: application/json' \
  -d '{"reason":"scheduled rotation","autoRewrap":true}'
```

The response includes `previousActiveVersion`, `newActiveVersion`, and
`rewrapJobId` when `autoRewrap` is true. Reuse the same `Idempotency-Key` when
retrying an ambiguous request.

## Monitor rewrap

```sh
curl -fsS "$BASE_URL/api/v1/tenants/$TENANT_ID/rewrap/$REWRAP_JOB_ID" \
  -H "Authorization: Bearer $TOKEN"
```

Wait for `status=COMPLETED`. `COMPLETED_WITH_ERRORS` means some items exhausted
retries; inspect `lastErrorSummary`, provider health, and the `key_rotation_job_items`
table. Restarting the worker retries `PENDING` items; it does not resurrect
`FAILED` items. Create a new rewrap job after fixing the cause.

Verify decryption with a non-production test secret group and check audit events
`key.rotated`, `secret_group.rewrapped`, and `key.rewrap_completed`.

## Retire old versions

Retire only after the rewrap job is complete and no secret groups reference the
old version.

```sh
curl -fsS -X POST "$BASE_URL/api/v1/tenants/$TENANT_ID/keys/$OLD_VERSION/retire" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"confirm":true}'
```

Retiring the active version or a still-referenced version returns `409`.
Retirement is not a rollback: once disabled, payloads encrypted to that KEK can
no longer be decrypted. Keep `DECRYPT_ONLY` versions until all consumers and
backups are outside the retention window.

## Rollback / recovery

- Rotation itself cannot be rolled back. If a new key is bad, fix the provider,
  rotate again, and rewrap.
- If the root key is unavailable, stop the worker, restore access, then
  restart workers; leases expire after 60 seconds.
- If the database is restored, re-run the worker against the restored state and
  verify `tenant_key_versions` and `key_rotation_jobs` consistency before
  resuming writes.
