import {
  createServer as createHttpServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { pathToFileURL } from 'node:url';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { loadConfig, type McpConfig } from './config.js';
import { createRateLimiter } from './rate-limit.js';
import { createServer } from './server.js';
import { createUpstream, type Upstream } from './upstream.js';

const MAX_BODY_BYTES = 256 * 1024;

function send(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

const rpcError = (res: ServerResponse, status: number, code: number, message: string, h = {}) =>
  send(res, status, { jsonrpc: '2.0', error: { code, message }, id: null }, h);

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('bad json'));
      }
    });
    req.on('error', reject);
  });
}

function clientIp(req: IncomingMessage, trustProxy: boolean): string {
  // Only believe X-Forwarded-For when a proxy we run sets it; otherwise any caller could mint a
  // fresh "address" per request and walk around the limit.
  const fwd = trustProxy ? req.headers['x-forwarded-for'] : undefined;
  const first = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(',')[0]?.trim();
  return first || req.socket.remoteAddress || 'unknown';
}

export function createHttpApp(config: McpConfig, upstream: Upstream = createUpstream(config)) {
  const limiter = createRateLimiter(config.rateLimitPerMin);

  const server = createHttpServer(async (req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;

    if (path === '/healthz' && req.method === 'GET') return send(res, 200, { status: 'ok' });
    if (path !== '/mcp') return send(res, 404, { error: 'not found' });

    const verdict = limiter.take(clientIp(req, config.trustProxy));
    if (!verdict.allowed) {
      return rpcError(res, 429, -32000, 'Rate limit exceeded. Try again shortly.', {
        'retry-after': String(verdict.retryAfterSec),
      });
    }
    // Stateless: no sessions, no server-initiated streams, so there is nothing for GET/DELETE.
    if (req.method !== 'POST') {
      return rpcError(res, 405, -32000, 'Method not allowed. POST JSON-RPC to /mcp.', {
        allow: 'POST',
      });
    }

    let body: unknown;
    try {
      body = await readBody(req);
    } catch (e) {
      const tooLarge = e instanceof Error && e.message === 'too large';
      return rpcError(
        res,
        tooLarge ? 413 : 400,
        -32700,
        tooLarge ? 'Body too large.' : 'Invalid JSON.',
      );
    }

    // One fresh server and transport per request: the SDK's stateless pattern, so concurrent
    // callers can never see each other's state (or each other's API key).
    const mcp = createServer(upstream);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on('close', () => {
      void transport.close();
      void mcp.close();
    });
    try {
      await mcp.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch {
      if (!res.headersSent) rpcError(res, 500, -32603, 'Internal error.');
    }
  });

  server.on('close', limiter.close);
  return server;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const config = loadConfig();
  createHttpApp(config).listen(config.port, () => {
    console.info(`aniron-mcp listening on :${config.port} (upstream ${config.apiBaseUrl})`);
  });
}
