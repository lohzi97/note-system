# note-system

Personal, local-first markdown note system: plain markdown files are the source of truth, synced
across devices over HTTPS + WebSocket. See [PLAN.md](./PLAN.md) for the design and roadmap.

## Development

Run every command through the pnpm wrapper (it keeps pnpm's store/cache in a writable temp dir):

```sh
./scripts/pnpm.sh install
./scripts/pnpm.sh check     # lint + typecheck + test + build + format:check
./scripts/pnpm.sh dev       # API server on :8787
./scripts/pnpm.sh dev:web   # Vite client on :5173
```

Run `./scripts/pnpm.sh check` before pushing. There is no GitHub Actions CI: deploys are local
(see `runbooks/deploy.md`).

`.tmp/` holds a private Notion export and is git-ignored; never commit it.
