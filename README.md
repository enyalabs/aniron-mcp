# @aniron/mcp

Read-only [MCP](https://modelcontextprotocol.io) server for [Aniron](https://aniron.ai): list models, estimate cost, check your balance.

## Use it (stdio)

```json
{
  "mcpServers": {
    "aniron": {
      "command": "npx",
      "args": ["-y", "@aniron/mcp"],
      "env": { "ANIRON_API_KEY": "sk-..." }
    }
  }
}
```

`ANIRON_API_KEY` is optional: only `get_balance` needs it.

## Remote (no install)

```bash
claude mcp add --transport http aniron https://mcp.aniron.ai/mcp
```

## Tools

| Tool            | Key needed | What it does                                                |
| --------------- | ---------- | ----------------------------------------------------------- |
| `list_models`   | no         | Models with context length, USD per 1M tokens, capabilities |
| `estimate_cost` | no         | USD estimate from a model id and token counts               |
| `get_balance`   | yes        | Remaining credit for your own key                           |

All tools are read-only. Docs: https://aniron.ai/docs/mcp. License: MIT.

## Development

```bash
pnpm install
pnpm build && pnpm typecheck && pnpm lint && pnpm test:run
pnpm dev   # HTTP server on :4200; point it at an API with ANIRON_API_BASE_URL (default http://localhost:4100)
```

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).
