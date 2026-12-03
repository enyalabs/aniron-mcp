import type { CatalogModel, ModelRow } from './upstream.js';

export type Capability = 'tools' | 'structured_output' | 'reasoning';

export interface ModelFilter {
  query?: string;
  supports?: Capability;
  /** Ceiling on the input price, USD per million tokens. Models with no fixed price are excluded. */
  maxInputPricePerMTok?: number;
  limit?: number;
}

const CAPABILITY_PARAM: Record<Capability, string> = {
  tools: 'tools',
  structured_output: 'structured_outputs',
  reasoning: 'reasoning',
};

/** `/v1/models` prices are decimal strings in USD per token; agents think in USD per million. */
function perMTok(perToken: string | undefined): number | null {
  if (perToken === undefined) return null;
  const n = Number(perToken) * 1e6;
  return Number.isFinite(n) ? Math.round(n * 1e6) / 1e6 : null;
}

export function listModels(rows: ModelRow[], f: ModelFilter = {}) {
  const q = f.query?.trim().toLowerCase();
  const out = rows
    .filter((m) => !q || m.id.toLowerCase().includes(q))
    .filter((m) => !f.supports || m.supported_parameters.includes(CAPABILITY_PARAM[f.supports]))
    .map((m) => ({
      id: m.id,
      context_length: m.context_length,
      max_output_tokens: m.top_provider.max_completion_tokens,
      input_modalities: m.architecture.input_modalities,
      output_modalities: m.architecture.output_modalities,
      input_usd_per_mtok: perMTok(m.pricing.prompt),
      output_usd_per_mtok: perMTok(m.pricing.completion),
      cached_input_usd_per_mtok: perMTok(m.pricing.input_cache_read),
      supports_tools: m.supported_parameters.includes('tools'),
      supports_structured_output: m.supported_parameters.includes('structured_outputs'),
      reasoning: m.supported_parameters.includes('reasoning'),
    }))
    .filter(
      (m) =>
        f.maxInputPricePerMTok === undefined ||
        (m.input_usd_per_mtok !== null && m.input_usd_per_mtok <= f.maxInputPricePerMTok),
    );
  return { total: out.length, models: out.slice(0, f.limit ?? 50) };
}

export interface CostInput {
  model: string;
  inputTokens: number;
  outputTokens: number;
  /** Part of `inputTokens` served from the provider's prompt cache. */
  cachedInputTokens?: number;
}

export type CostResult =
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; error: string };

const usd = (n: number) => Math.round(n * 1e8) / 1e8;

export function estimateCost(
  models: CatalogModel[],
  tariffVersion: string | undefined,
  c: CostInput,
): CostResult {
  const id = c.model.trim();
  const m = models.find((x) => x.name === id) ?? models.find((x) => x.name === `aniron/${id}`);
  if (!m) return { ok: false, error: `Unknown model "${id}". Call list_models for valid ids.` };
  if (m.inputPerMTok === null || m.outputPerMTok === null) {
    return {
      ok: false,
      error: `${m.name} has no fixed per-token price (passthrough pricing), so it cannot be estimated.`,
    };
  }
  const cached = c.cachedInputTokens ?? 0;
  if (cached > c.inputTokens) {
    return { ok: false, error: 'cached_input_tokens cannot exceed input_tokens.' };
  }
  // Where the catalog publishes no cache-read price, cached tokens are priced as plain input,
  // which is the worst case the gateway can charge (never an under-estimate).
  const cacheRate = m.cacheReadInputPerMTok ?? m.inputPerMTok;
  const input = ((c.inputTokens - cached) * m.inputPerMTok) / 1e6;
  const cache = (cached * cacheRate) / 1e6;
  const output = (c.outputTokens * m.outputPerMTok) / 1e6;
  return {
    ok: true,
    value: {
      model: m.name,
      estimated_cost_usd: usd(input + cache + output),
      breakdown_usd: { input: usd(input), cached_input: usd(cache), output: usd(output) },
      rates_usd_per_mtok: {
        input: m.inputPerMTok,
        cached_input: cacheRate,
        output: m.outputPerMTok,
      },
      tariff_version: tariffVersion ?? null,
      assumptions: [
        'Standard service tier; priority-tier requests cost more.',
        'Cache writes are not modelled; tokens written to a prompt cache are billed above the input rate.',
        m.reasoning
          ? 'Reasoning model: reasoning tokens are billed as output, so real output usually exceeds the visible answer.'
          : 'Billed on the token counts you supplied; real counts come from the provider tokenizer.',
        'This is an estimate from published prices, not a quote and not a spending cap.',
      ],
    },
  };
}
