#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadConfig } from './config.js';
import { createServer } from './server.js';
import { createUpstream } from './upstream.js';

// stdout carries the protocol; anything human goes to stderr.
const config = loadConfig();
const server = createServer(createUpstream(config), { apiKey: process.env.ANIRON_API_KEY });
await server.connect(new StdioServerTransport());
console.error(`aniron-mcp (stdio) ready, upstream ${config.apiBaseUrl}`);
