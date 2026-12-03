import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it, vi } from 'vitest';
import { createServer } from '../src/server.js';
import { estimateCost } from '../src/tools.js';
import { type CatalogModel, createUpstream } from '../src/upstream.js';

const model = (o: Partial<CatalogModel>): CatalogModel => ({
  name: 'aniron/small',
  tier: 'open',
  contextWindow: 128000,
  maxOutput: 8192,
  inputPerMTok: 0.5,
  outputPerMTok: 2,
  cacheReadInputPerMTok: 0.1,
  reasoning: false,
  toolCall: true,
  structuredOutput: true,
  modalities: { input: ['text'], output: ['text'] },
  ...o,
});

const CATALOG = {
  models: [
    model({}),
    model({
      name: 'aniron/thinker',
      inputPerMTok: 3,
      outputPerMTok: 12,
      cacheReadInputPerMTok: null,
      reasoning: true,
    }),
    model({ name: 'aniron/frontier', tier: 'frontier', inputPerMTok: null, outputPerMTok: null }),
  ],
  verification: 'checked',
  tariffVersion: 'abc123',
};

const row = (id: string, prompt: string, params: string[]) => ({
  id,
  context_length: 128000,
  pricing: { prompt, completion: '0.000002' },
  architecture: { input_modalities: ['text'], output_modalities: ['text'] },
  top_provider: { max_completion_tokens: 8192 },
  supported_parameters: ['max_tokens', ...params],
});
const MODELS = {
  object: 'list',
  data: [
    row('aniron/small', '0.0000005', ['tools']),
    row('aniron/thinker', '0.000003', ['reasoning']),
  ],
};

function stubFetch() {
  return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    const auth = new Headers(init?.headers).get('authorization');
    if (path === '/v1/models') return Response.json(MODELS);
    if (path === '/v1/catalog') return Response.json(CATALOG);
    if (path === '/v1/credits') {
      return auth === 'Bearer sk-good'
        ? Response.json({
            data: { scope: 'account', total_credits: 10, total_usage: 2.5, limit_remaining: 7.5 },
          })
        : new Response('{}', { status: 401 });
    }
    return new Response('nope', { status: 404 });
  });
}

async function connect(fetchImpl: typeof fetch, apiKey?: string) {
  const upstream = createUpstream({ apiBaseUrl: 'http://api.test' }, fetchImpl);
  const server = createServer(upstream, { apiKey });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(b);
  return client;
}

const text = (r: unknown) =>
  ((r as { content: { text: string }[] }).content[0] as { text: string }).text;

describe('estimateCost', () => {
  it('matches hand arithmetic', () => {
    // 1M in * $0.5 + 500k out * $2 = 0.5 + 1.0
    const r = estimateCost(CATALOG.models, 'v', {
      model: 'aniron/small',
      inputTokens: 1_000_000,
      outputTokens: 500_000,
    });
    expect(r).toMatchObject({ ok: true, value: { estimated_cost_usd: 1.5 } });
  });
  it('prices cached input at the cache-read rate, else at the input rate', () => {
    const a = estimateCost(CATALOG.models, 'v', {
      model: 'aniron/small',
      inputTokens: 1_000_000,
      outputTokens: 0,
      cachedInputTokens: 1_000_000,
    });
    expect(a).toMatchObject({ ok: true, value: { estimated_cost_usd: 0.1 } });
    const b = estimateCost(CATALOG.models, 'v', {
      model: 'thinker',
      inputTokens: 1_000_000,
      outputTokens: 0,
      cachedInputTokens: 1_000_000,
    });
    expect(b).toMatchObject({ ok: true, value: { estimated_cost_usd: 3 } });
  });
  it('refuses unknown, unpriced and inconsistent input', () => {
    expect(
      estimateCost(CATALOG.models, 'v', { model: 'x', inputTokens: 1, outputTokens: 1 }),
    ).toMatchObject({ ok: false });
    expect(
      estimateCost(CATALOG.models, 'v', {
        model: 'aniron/frontier',
        inputTokens: 1,
        outputTokens: 1,
      }),
    ).toMatchObject({ ok: false });
    expect(
      estimateCost(CATALOG.models, 'v', {
        model: 'aniron/small',
        inputTokens: 1,
        outputTokens: 1,
        cachedInputTokens: 2,
      }),
    ).toMatchObject({ ok: false });
  });
});

describe('MCP tools over an in-memory transport', () => {
  it('lists the three tools as read-only', async () => {
    const client = await connect(stubFetch());
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'estimate_cost',
      'get_balance',
      'list_models',
    ]);
    expect(tools.every((t) => t.annotations?.readOnlyHint)).toBe(true);
  });

  it('list_models converts prices and filters', async () => {
    const client = await connect(stubFetch());
    const all = JSON.parse(text(await client.callTool({ name: 'list_models', arguments: {} })));
    expect(all.total).toBe(2);
    expect(all.models[0]).toMatchObject({
      id: 'aniron/small',
      input_usd_per_mtok: 0.5,
      output_usd_per_mtok: 2,
      supports_tools: true,
    });
    const r = JSON.parse(
      text(await client.callTool({ name: 'list_models', arguments: { supports: 'reasoning' } })),
    );
    expect(r.models.map((m: { id: string }) => m.id)).toEqual(['aniron/thinker']);
    const cheap = JSON.parse(
      text(
        await client.callTool({ name: 'list_models', arguments: { max_input_price_per_mtok: 1 } }),
      ),
    );
    expect(cheap.models.map((m: { id: string }) => m.id)).toEqual(['aniron/small']);
  });

  it('estimate_cost works, and reports errors as tool errors', async () => {
    const client = await connect(stubFetch());
    const ok = await client.callTool({
      name: 'estimate_cost',
      arguments: { model: 'aniron/small', input_tokens: 2000, output_tokens: 1000 },
    });
    expect(JSON.parse(text(ok)).estimated_cost_usd).toBe(0.003);
    const bad = await client.callTool({
      name: 'estimate_cost',
      arguments: { model: 'nope', input_tokens: 1, output_tokens: 1 },
    });
    expect(bad.isError).toBe(true);
  });

  it('sends X-Aniron-App: mcp upstream and caches public reads', async () => {
    const f = stubFetch();
    const client = await connect(f);
    await client.callTool({ name: 'list_models', arguments: {} });
    await client.callTool({ name: 'list_models', arguments: {} });
    expect(f).toHaveBeenCalledTimes(1);
    expect(new Headers(f.mock.calls[0]?.[1]?.headers).get('x-aniron-app')).toBe('mcp');
  });

  it('get_balance needs a key and never leaks it', async () => {
    const none = await (await connect(stubFetch())).callTool({
      name: 'get_balance',
      arguments: {},
    });
    expect(none.isError).toBe(true);
    const ok = await (await connect(stubFetch(), 'sk-good')).callTool({
      name: 'get_balance',
      arguments: {},
    });
    expect(JSON.parse(text(ok))).toMatchObject({ limit_remaining_usd: 7.5 });
    const bad = await (await connect(stubFetch(), 'sk-bad')).callTool({
      name: 'get_balance',
      arguments: {},
    });
    expect(bad.isError).toBe(true);
    expect(text(bad)).not.toContain('sk-bad');
  });

  it('turns an upstream outage into a clean tool error', async () => {
    const down = vi.fn(async () => {
      throw new Error('ECONNREFUSED http://secret-internal:1');
    });
    const r = await (await connect(down as unknown as typeof fetch)).callTool({
      name: 'list_models',
      arguments: {},
    });
    expect(r.isError).toBe(true);
    expect(text(r)).not.toContain('secret-internal');
  });
});
