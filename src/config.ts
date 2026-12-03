/** Everything the service reads from the environment, in one place. No secrets live here. */
export interface McpConfig {
  /** Public Aniron API, e.g. https://api.aniron.ai. Never a gateway or admin URL. */
  apiBaseUrl: string;
  port: number;
  /** Requests per IP per minute on `/mcp`. */
  rateLimitPerMin: number;
  /** Key the rate limit on X-Forwarded-For. Only set behind a proxy you control. */
  trustProxy: boolean;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): McpConfig {
  return {
    apiBaseUrl: (env.ANIRON_API_BASE_URL ?? 'http://localhost:4100').replace(/\/+$/, ''),
    port: Number(env.PORT ?? 4200),
    rateLimitPerMin: Number(env.MCP_RATE_LIMIT_PER_MIN ?? 60),
    trustProxy: env.MCP_TRUST_PROXY === '1',
  };
}
