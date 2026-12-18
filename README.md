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

Maintainers: release steps (npm staging, MCP Registry listing) are in [docs/mcp-quickstart.md](../../docs/mcp-quickstart.md#publishing-aniron-mcp-to-npm).
