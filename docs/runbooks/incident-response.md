# Runbook: security incident response

## Immediate actions

1. Preserve evidence: snapshot logs, audit events, Kubernetes events, and
   provider audit logs. Do not rotate keys before capturing state.
2. Rotate `TOKEN_SIGNING_KEY_FILE` (replacing the Ed25519 pair invalidates
   previously issued tokens), rotate any exposed API client secrets with
   `PATCH /api/v1/clients/:id {"rotateSecret":true}`, and disable suspicious
   clients with `{"status":"DISABLED"}`.
3. Revoke exposed Git provider tokens and patch affected Git destinations.
4. Restrict network access to the API, worker, and PostgreSQL.

## Key compromise decision tree

- **Tenant KEK suspected compromised**: rotate the tenant key, wait for rewrap
  completion, then retire the old version. Consider re-encrypting payloads with
  new DEKs by rewriting secret groups after the KEK rewrap.
- **Platform root key compromised**: treat all tenant KEKs as compromised.
  Migrate to a new root key, rotate every tenant key, rewrap, retire old keys,
  and re-encrypt payloads. The old root key cannot be reused safely.
- **Database compromised but KEK material is wrapped**: plaintext payloads and
  unwrapped keys were not stored; still rotate tenant keys and Git credentials
  and review audit/outbox integrity.

## Validation

- Confirm no plaintext appears in logs, Git, database payload columns, or
  provider request logs.
- Verify audit continuity and check for unexpected `plaintext_read`,
  `git_destination.*`, or key operations.
- Run the full test suite and a render smoke test against a non-production
  tenant.
- Document timeline, scope, affected tenants, and follow-up actions.
