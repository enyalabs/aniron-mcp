import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SERVER_VERSION } from '../src/server.js';

// The version the MCP server announces must match what is published to npm and the registry.
describe('SERVER_VERSION', () => {
  it('matches package.json and server.json', () => {
    const read = (f: string) =>
      JSON.parse(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'));
    expect(SERVER_VERSION).toBe(read('package.json').version);
    expect(SERVER_VERSION).toBe(read('server.json').version);
  });
});
