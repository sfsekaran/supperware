# CLAUDE.md

Guidance for Claude Code working in this repository lives in [AGENTS.md](./AGENTS.md).

Read `AGENTS.md` first — it covers the repo layout, all Makefile commands, environment
variables, the recipe parse pipeline, ingredient parsing, frontend/extension structure,
and the non-obvious conventions (Vite proxy allowlist, `index.css` responsive pattern).

Claude-specific notes:

- Keep `AGENTS.md` and this file in sync if you update either.
- After changes under `api/`, run `cd api && bundle exec rspec` (or the affected spec).
- After changes under `web/`, run `cd web && npm run lint` and `npm run build` to catch
  TypeScript errors (the build runs `tsc -b`).
