# Runbook: Git destination sync failures

## Symptoms

- Destination `status=ERROR`.
- `GET /api/v1/git-destinations/:id/sync-status` shows
  `outbox.dead > 0` or a growing `outbox.pending`.
- `clavis_git_sync_destination_failures_total` or
  `clavis_git_sync_events_total{outcome="failed"}` increases.

## Triage

1. Read `lastErrorCode` and the latest audit events (`git_destination.tested`,
   `git_destination.sync_requested`). Credentials are never returned or logged.
2. Test the connection:

   ```sh
   curl -fsS -X POST "$BASE_URL/api/v1/git-destinations/$DESTINATION_ID/test" \
     -H "Authorization: Bearer $TOKEN"
   ```

3. Check `sync-status` for the tenant outbox backlog.
4. Common codes:
   - `AUTH_FAILED`: token expired/revoked or missing repository permissions.
     Patch the destination with a new `accessToken`; this clears `ERROR` when
     set to `ACTIVE` or on the next successful sync.
   - `RATE_LIMITED`: provider throttling; the outbox retries with backoff.
   - `NOT_FOUND`: wrong owner/repository/branch, deleted repository, or missing
     git credential configuration.
   - `INVALID_PROJECTION_PATH` / `TEMPLATE_*`: fix the secret group
     `syncLocation`, destination `basePath`, or `outputTemplate`.
   - `INVALID_RENDERED_OUTPUT`: the template produced JSON/YAML missing required
     `EncryptedSecretGroup` or `EncryptedTenant` fields.
   - `REMOTE_UNAVAILABLE` / `REMOTE_ERROR`: provider outage; retry later.
   - `CREDENTIAL_UNAVAILABLE`: `GIT_CREDENTIAL_ENCRYPTION_KEY_FILE` is missing or
     unreadable, or the encrypted credential cannot be decrypted.

## Recover

- Update the destination token/config and set `status=ACTIVE`.
- For `DEAD` events, trigger a manual sync to enqueue fresh events:

  ```sh
  curl -fsS -X POST "$BASE_URL/api/v1/git-destinations/$DESTINATION_ID/sync" \
    -H "Authorization: Bearer $TOKEN"
  ```

- The worker compares remote content before writing, so re-syncing is idempotent
  for active and retained deleted groups.
- Rewrap-generated secret-group events wait for their tenant key-rotation
  projection. If `tenant.yaml` is `DEAD`, resolve that event before the
  dependent group documents can publish.
- Paused destinations are skipped; resume by patching `status=ACTIVE`.
- If a deletion was projected with `DELETE` and must be restored, restore the
  secret group and run a manual sync; Git history retains the prior commit.

## Verify

- `sync-status` shows `pending=0`, `processing=0`, `dead=0`.
- Destination `lastSyncedAt` advances and `lastErrorCode` is null.
- The expected file content is encrypted and contains no plaintext.
