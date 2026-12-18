# Contributing

Thanks for helping. A few ground rules:

- Open pull requests against the `develop` branch. PRs targeting any other branch are closed
  automatically.
- This repository is a mirror of a package that lives in an internal monorepo, which is the source
  of truth. Maintainers port accepted changes there, so a merged PR may land in a later release
  rather than immediately.
- Keep changes small and focused. Run before pushing:

```bash
pnpm install
pnpm lint && pnpm typecheck && pnpm build && pnpm test:run
```

- Add or update tests for behavior changes. Never commit secrets, API keys or `.env` files.
- Report security issues privately, see [SECURITY.md](SECURITY.md).
