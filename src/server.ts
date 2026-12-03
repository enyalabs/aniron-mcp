import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { estimateCost, listModels } from './tools.js';
import { type Upstream, UpstreamError } from './upstream.js';

export const SERVER_NAME = 'aniron';
export const SERVER_VERSION = '0.1.0';

type Result = { content: { type: 'text'; text: string }[]; isError?: boolean };

const json = (v: unknown): Result => ({
  content: [{ type: 'text', text: JSON.stringify(v, null, 2) }],
});
const fail = (text: string): Result => ({ content: [{ type: 'text', text }], isError: true });

/** An upstream failure is told to the agent; anything else is our bug and says nothing internal. */
async function guarded(run: () => Promise<Result>): Promise<Result> {
  try {
    return await run();
  } catch (err) {
    return fail(err instanceof UpstreamError ? err.message : 'Internal error.');
  }
}

/**
 * Where `get_balance` finds the caller's key: the `Authorization: Bearer sk-...` header of the
 * MCP request (remote), else `ANIRON_API_KEY` (stdio, where the user's own process env is the
 * caller). The key is forwarded once and never stored or logged.
 */
function callerKey(
  headers: Record<string, string | string[] | undefined> | undefined,
  env: string | undefined,
) {
  const h = headers?.authorization;
  const fromHeader = /^Bearer\s+(sk-\S+)$/i.exec(Array.isArray(h) ? (h[0] ?? '') : (h ?? ''))?.[1];
  return fromHeader ?? env;
}

export function createServer(upstream: Upstream, env: { apiKey?: string } = {}): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });
  const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

  server.registerTool(
    'list_models',
    {
      title: 'List Aniron models',
      description:
        'List models served by Aniron with context length, USD price per million tokens and capabilities. Public data, no API key needed.',
      inputSchema: {
        query: z.string().optional().describe('Case-insensitive substring of the model id'),
        supports: z.enum(['tools', 'structured_output', 'reasoning']).optional(),
        max_input_price_per_mtok: z
          .number()
          .nonnegative()
          .optional()
          .describe('Only models whose input price is at or below this many USD per 1M tokens'),
        limit: z.number().int().min(1).max(200).optional().describe('Default 50'),
      },
      annotations: readOnly,
    },
    (a) =>
      guarded(async () =>
        json(
          listModels(await upstream.models(), {
            query: a.query,
            supports: a.supports,
            maxInputPricePerMTok: a.max_input_price_per_mtok,
            limit: a.limit,
          }),
        ),
      ),
  );

  server.registerTool(
    'estimate_cost',
    {
      title: 'Estimate request cost',
      description:
        'Estimate the USD cost of a request from published Aniron prices, given a model id and input/output token counts. An estimate only: it is not a quote and not a spending cap.',
      inputSchema: {
        model: z.string().min(1).describe('Model id from list_models, e.g. aniron/llama-3.3-70b'),
        input_tokens: z.number().int().nonnegative(),
        output_tokens: z.number().int().nonnegative(),
        cached_input_tokens: z
          .number()
          .int()
          .nonnegative()
          .optional()
          .describe('Part of input_tokens served from the prompt cache'),
      },
      annotations: readOnly,
    },
    (a) =>
      guarded(async () => {
        const catalog = await upstream.catalog();
        const r = estimateCost(catalog.models, catalog.tariffVersion, {
          model: a.model,
          inputTokens: a.input_tokens,
          outputTokens: a.output_tokens,
          cachedInputTokens: a.cached_input_tokens,
        });
        return r.ok ? json(r.value) : fail(r.error);
      }),
  );

  server.registerTool(
    'get_balance',
    {
      title: 'Get remaining credit',
      description:
        'Remaining credit for YOUR Aniron API key. Needs ANIRON_API_KEY (stdio) or an Authorization: Bearer header (remote). Read-only.',
      inputSchema: {},
      annotations: { ...readOnly, openWorldHint: true },
    },
    (_a, extra) =>
      guarded(async () => {
        const key = callerKey(extra.requestInfo?.headers, env.apiKey);
        if (!key) {
          return fail(
            'No API key. Set ANIRON_API_KEY, or send an Authorization: Bearer sk-... header.',
          );
        }
        const { data } = await upstream.credits(key);
        return json({
          scope: data.scope,
          total_credits_usd: data.total_credits,
          total_usage_usd: data.total_usage,
          limit_remaining_usd: data.limit_remaining,
          note: 'Remaining credit is a snapshot: requests already in flight can still finish past zero.',
        });
      }),
  );

  return server;
}
