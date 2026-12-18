import type { McpConfig } from './config.js';

/**
 * The slice of the public Aniron API this server reads. Declared here, not imported from
 * a shared package: the MCP server talks to the API over HTTP like any other client, so a field
 * that is not in the wire format is not a field we can rely on.
 */
export interface CatalogModel {
  name: string;
  tier: 'open' | 'frontier';
  contextWindow: number | null;
  maxOutput: number | null;
  /** USD per million tokens. Null for frontier passthrough (no fixed price). */
  inputPerMTok: number | null;
  outputPerMTok: number | null;
  cacheReadInputPerMTok: number | null;
  reasoning: boolean;
  toolCall: boolean;
  structuredOutput: boolean;
  modalities: { input: string[]; output: string[] };
}

export interface Catalog {
  models: CatalogModel[];
  verification: string;
  tariffVersion?: string;
}

/** One row of public `GET /v1/models` (OpenAI/OpenRouter shape; prices are USD per TOKEN). */
export interface ModelRow {
  id: string;
  context_length: number | null;
  pricing: { prompt?: string; completion?: string; input_cache_read?: string };
  architecture: { input_modalities: string[]; output_modalities: string[] };
  top_provider: { max_completion_tokens: number | null };
  supported_parameters: string[];
}

export interface KeyCredits {
  data: {
    scope: 'account' | 'sub_account';
    total_credits: number | null;
    total_usage: number;
    limit_remaining: number | null;
  };
}

/** A failure we can show an agent verbatim: no upstream URL, no stack. */
export class UpstreamError extends Error {}

const CACHE_TTL_MS = 60_000;
const TIMEOUT_MS = 10_000;

export interface Upstream {
  models(): Promise<ModelRow[]>;
  catalog(): Promise<Catalog>;
  credits(apiKey: string): Promise<KeyCredits>;
}

export function createUpstream(
  config: Pick<McpConfig, 'apiBaseUrl'>,
  fetchImpl: typeof fetch = fetch,
): Upstream {
  async function get<T>(path: string, headers: Record<string, string> = {}): Promise<T> {
    let res: Response;
    try {
      res = await fetchImpl(`${config.apiBaseUrl}${path}`, {
        headers: { accept: 'application/json', 'x-aniron-app': 'mcp', ...headers },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new UpstreamError('The Aniron API is unreachable right now. Try again shortly.');
    }
    if (res.status === 401) throw new UpstreamError('The API key was rejected (401).');
    if (!res.ok) throw new UpstreamError(`The Aniron API returned HTTP ${res.status}.`);
    return (await res.json()) as T;
  }

  // Public reads are cached for a minute so MCP traffic is not API traffic. Concurrent callers
  // share one request, and a failure is never cached.
  function cached<T>(path: string, read: (body: never) => T): () => Promise<T> {
    let hit: { value: T; until: number } | null = null;
    let inflight: Promise<T> | null = null;
    return () => {
      if (hit && Date.now() < hit.until) return Promise.resolve(hit.value);
      inflight ??= get<never>(path)
        .then((body) => {
          const value = read(body);
          hit = { value, until: Date.now() + CACHE_TTL_MS };
          return value;
        })
        .finally(() => {
          inflight = null;
        });
      return inflight;
    };
  }

  return {
    models: cached('/v1/models', (b: { data: ModelRow[] }) => b.data),
    catalog: cached('/v1/catalog', (b: Catalog) => b),
    credits: (apiKey) => get<KeyCredits>('/v1/credits', { authorization: `Bearer ${apiKey}` }),
  };
}
