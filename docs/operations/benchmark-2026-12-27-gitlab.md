# Benchmark: real GitLab sync with one API and two workers

**Date:** 2026-12-27
**Clavis version:** v0.1.1 (`005204b`, released as v0.1.1)
**Git provider:** gitlab.com, free-plan project access token
**Result:** API writes and metadata reads sustained; Git sync completed for 4 branches × 100 secret groups with `WORKER_CONCURRENCY=50`, bounded by GitLab's 100 requests/minute token rate limit.

## Environment

| Component | Setting |
| --- | --- |
| Clavis processes | 1 API (`ROLE=api`) + 2 workers (`ROLE=worker`), Node.js 22, same macOS host |
| Database | PostgreSQL 16 (alpine) in a local Podman container |
| Git destination | 4 branches in a private GitLab.com test project (`main` untouched) |
| Git credential | Project access token (free plan), `api` scope |
| Sync batching | `GIT_SYNC_BATCH_WINDOW_SECONDS=30` |
| Sync concurrency | `WORKER_CONCURRENCY=50` (default is 10) |
| DB pool | `DATABASE_POOL_MAX=20` (default) |
| API rate limiter | Disabled (`RATE_LIMIT_ENABLED=false`) to measure backend capacity |
| Workload | 4 destinations × 1 tenant × 100 secret groups (400 groups, 5 string keys per group) |
| Creation concurrency | 100 concurrent group creates per destination (destinations run in sequential waves to stay under the test host's 128-connection listen backlog) |
| Read benchmark | 1,200 metadata list requests at concurrency 50 |
| Update benchmark | 100 concurrent metadata updates per destination (two commits wave) |

All test branches, processes, and containers were removed after the run.

## Results

### API throughput (single API process, rate limiter off)

| Workload | Requests | Errors | Duration | Throughput | p50 | p95 | p99 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Create secret groups | 400 | 0 | 937.7 ms | 426.6 req/s | 141.7 ms | 327.6 ms | 342.7 ms |
| Update metadata (PATCH) | 400 | 0 | 589.5 ms | 678.5 req/s | 106.1 ms | 153.8 ms | 159.8 ms |
| List secret groups (metadata) | 1,200 | 0 | 3,134.2 ms | 382.9 req/s | 117.6 ms | 204.7 ms | 250.0 ms |

Per-destination creation waves (100 concurrent requests each): 348.8 ms, 197.0 ms, 171.7 ms, 220.0 ms.

> The default API rate limiter (`RATE_LIMIT_MAX_REQUESTS=600` per 60 s per principal) was disabled for this benchmark. With defaults enabled, API request throughput is capped at that limit.

### Git sync

| Phase | Completion | Commits | Files per branch | Outbox |
| --- | ---: | --- | --- | --- |
| Initial create sync | 236.9 s after last write | 4 (1 per branch) | 101 (tenant + 100 groups) | 404 completed, 0 pending/dead |
| Update wave sync | 239.6 s after last write | 4 (1 per branch) | 101 (100 changed group files) | 804 total completed, 0 pending/dead |

- Both workers were used: initial commits landed as two pairs on the same second (`19:21:49` for branches 1/2, `19:23:52` for branches 3/4).
- Update commits were distributed across workers and paced by the shared token quota (`19:25:56`, `19:26:57`, `19:26:58`, `19:27:59`).
- All 4 branches rendered back to the expected plaintext via `POST /api/v1/render/secret-group`; no plaintext appeared in committed Git files.
- Final state: 400 secret groups, 804 outbox events `COMPLETED`, 0 `DEAD`, 0 pending batches.

## Rate-limit analysis

Observed GitLab response headers on this token:

```text
ratelimit-limit: 100
ratelimit-name: burst_traffic_per_user_free_plan
retry-after: 36
```

The limit is a shared per-token quota (100 API requests per minute), not a per-connection/per-request concurrency limit. With `WORKER_CONCURRENCY=50`:

- Parallel reads reduce wait time per branch but cannot exceed the shared 100 requests/minute quota.
- The provider performs one GET per changed file (plus one commit per batch) after reusing the pre-read remote state; the previous implementation performed two GETs per file.
- 429 responses are retried per request honoring `Retry-After` / rate-limit reset headers instead of failing and restarting the whole batch.
- 100 groups/tenant + tenant document per branch = ~101 reads + 1 commit per branch, so a pair of branches consumes about 204 requests and takes roughly two minutes on this token; four branches take about four minutes. That accounts for the ~237 s sync time (including the 30 s batch window).
- For strict GitLab free-plan tokens, `WORKER_CONCURRENCY` above the default (10) mostly increases burstiness without increasing completed throughput; a higher-limit token is needed to sync large batches faster.

## Observations and constraints

- **Worker fairness:** workers now claim one destination batch at a time, allowing both workers to process separate destinations concurrently instead of one worker claiming all available batches.
- **Test-host constraint:** running 400 simultaneous new TCP connections on macOS overflows the 128-connection listen backlog, so creation/updates were measured as 100 concurrent requests per destination in sequential waves. The API still processed all 400 requests in under one second.
- **Not production capacity:** API, workers, and PostgreSQL share a single laptop/VM; GitLab.com network latency and the token quota are included in sync timings. These numbers are a reproducibility baseline, not a capacity guarantee.
