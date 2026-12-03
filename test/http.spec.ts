import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createHttpApp } from '../src/http.js';
import { createRateLimiter } from '../src/rate-limit.js';
import type { Upstream } from '../src/upstream.js';

const upstream: Upstream = {
  models: async () => [],
  catalog: async () => ({ models: [], verification: 'checked' }),
  credits: async () => ({
    data: { scope: 'account', total_credits: 1, total_usage: 0, limit_remaining: 1 },
  }),
};

const open: { close: () => void }[] = [];
afterEach(() => {
  for (const s of open.splice(0)) s.close();
});

async function start(rateLimitPerMin = 60) {
  const app = createHttpApp(
    { apiBaseUrl: 'http://x', port: 0, rateLimitPerMin, trustProxy: false },
    upstream,
  );
  await new Promise<void>((r) => app.listen(0, '127.0.0.1', r));
  open.push(app);
  return `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
}

const rpc = (url: string, body: unknown) =>
  fetch(`${url}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify(body),
  });

describe('http transport', () => {
  it('serves /healthz', async () => {
    const url = await start();
    const r = await fetch(`${url}/healthz`);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ status: 'ok' });
  });

  it('answers tools/list statelessly', async () => {
    const url = await start();
    const r = await rpc(url, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    expect(r.status).toBe(200);
    const body = (await r.json()) as { result: { tools: { name: string }[] } };
    expect(body.result.tools.map((t) => t.name)).toContain('estimate_cost');
  });

  it('rejects GET /mcp and bad JSON, and 404s elsewhere', async () => {
    const url = await start();
    expect((await fetch(`${url}/mcp`)).status).toBe(405);
    const bad = await fetch(`${url}/mcp`, { method: 'POST', body: '{nope' });
    expect(bad.status).toBe(400);
    expect((await fetch(`${url}/other`)).status).toBe(404);
  });

  it('rate limits per IP with Retry-After, but not /healthz', async () => {
    const url = await start(2);
    const call = () => rpc(url, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    expect((await call()).status).toBe(200);
    expect((await call()).status).toBe(200);
    const blocked = await call();
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await fetch(`${url}/healthz`)).status).toBe(200);
  });
});

describe('rate limiter', () => {
  it('reopens after the window', () => {
    let t = 0;
    const l = createRateLimiter(1, 1000, () => t);
    expect(l.take('a').allowed).toBe(true);
    expect(l.take('a').allowed).toBe(false);
    expect(l.take('b').allowed).toBe(true);
    t = 1001;
    expect(l.take('a').allowed).toBe(true);
    l.close();
  });
});
