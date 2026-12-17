#!/usr/bin/env node
const baseUrl = process.env.BASE_URL;
const token = process.env.TOKEN;
const tenantId = process.env.TENANT_ID;
const secretGroupId = process.env.SECRET_GROUP_ID;
const concurrency = Number(process.env.CONCURRENCY ?? '10');
const durationSeconds = Number(process.env.DURATION_SECONDS ?? '10');

if (!baseUrl || !token || !tenantId) {
  console.error('BASE_URL, TOKEN and TENANT_ID are required');
  process.exit(2);
}

const headers = { Authorization: `Bearer ${token}` };
const endpoints = [
  `/api/v1/tenants/${tenantId}`,
  `/api/v1/tenants/${tenantId}/secret-groups?limit=20`,
  ...(secretGroupId
    ? [`/api/v1/tenants/${tenantId}/secret-groups/${secretGroupId}`]
    : []),
];

const latencies = [];
let failures = 0;
let requests = 0;
const deadline = Date.now() + durationSeconds * 1000;

async function worker() {
  while (Date.now() < deadline) {
    const path = endpoints[requests % endpoints.length];
    const started = performance.now();
    try {
      const response = await fetch(`${baseUrl}${path}`, { headers });
      if (!response.ok) {
        failures += 1;
      }
      await response.arrayBuffer();
    } catch {
      failures += 1;
    } finally {
      latencies.push(performance.now() - started);
      requests += 1;
    }
  }
}

await Promise.all(Array.from({ length: concurrency }, () => worker()));
latencies.sort((a, b) => a - b);
const percentile = (p) => latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * p))] ?? 0;
console.log(
  JSON.stringify(
    {
      requests,
      failures,
      concurrency,
      durationSeconds,
      rps: Number((requests / durationSeconds).toFixed(2)),
      p50_ms: Number(percentile(0.5).toFixed(2)),
      p95_ms: Number(percentile(0.95).toFixed(2)),
      p99_ms: Number(percentile(0.99).toFixed(2)),
    },
    null,
    2,
  ),
);
process.exit(failures > 0 ? 1 : 0);
