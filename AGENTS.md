# AGENTS.md

Guidance for AI coding agents (and humans) working in this repository.

Supperware is a recipe keeper: save recipes from a URL or by pasting text, they're
stored cleanly, scaled to any serving size, and shown in a calm kitchen-friendly view.
The whole codebase is MIT... no — it's GPL v3 (see `LICENSE`).

## Repository layout

```
supperware/
  api/          Rails 8.1 API-only app (PostgreSQL + Sidekiq + Redis) — port 3000
  web/          React 19 + Vite + TanStack Query + Zustand + Tailwind v4 — port 3001
  extension/    Chrome MV3 browser extension (no build step)
  docs/         Freeform notes, feature ideas, LLM design notes
  Makefile      All dev tasks
  CLAUDE.md     Thin pointer to this file (keep it that way)
  docker-compose.yml   postgres + redis
```

## Commands

All tasks are driven from the repo root via the Makefile.

```bash
make setup        # First-time: docker up, bundle install, npm install, db create/migrate, git hooks
make dev          # Start API (3000) + Sidekiq + Vite (3001) in tmux (falls back to bg)
make dev-bg       # Same, but as background shell jobs; logs to api/log/*, web/vite.log
make stop-bg      # Kill background processes started by dev-bg
make api          # Rails API only
make web          # Vite frontend only
make sidekiq      # Sidekiq worker only
make db           # docker compose up -d (postgres + redis)
make stop / ps / logs   # Docker service management

make migrate      # Run pending migrations
make rollback     # Rollback last migration
make seed         # db:seed
make reset        # Drop, create, migrate
make console      # Rails console
make routes       # Print Rails routes
make test         # Run RSpec (api/)
make install-hooks   # Install scripts/pre-push as a git hook
```

Run a single spec:

```bash
cd api && bundle exec rspec spec/path/to/file_spec.rb
```

Frontend: `cd web && npm run dev | build | lint | preview`.

> **Vite proxy:** the dev server proxies `/api/v1/*` to `localhost:3000`. The allowlist
> is **explicit** in `web/vite.config.ts` — when you add a new controller / path prefix,
> add it there or the dev proxy will 404 it.

## Environment

All runtime config lives in `api/.env` (gitignored). Copy from `api/.env.example`.

| Variable | Default | Purpose |
|---|---|---|
| `OLLAMA_URL` | `http://localhost:11434` | Ollama server for text-paste parsing |
| `OLLAMA_MODEL` | `llama3.1:8b` (code default) / `qwen2.5:14b` (docs) | LLM for text paste |
| `OLLAMA_KEEP_ALIVE` | `30m` | Keep model loaded between calls |
| `CORS_ORIGINS` | `http://localhost:3001` | Comma-separated allowed origins |
| `REDIS_URL` | `redis://localhost:6379/0` | Sidekiq backend |

Text-paste parsing requires a locally-running Ollama with the configured model pulled.

## Architecture

### API (`api/`) — Rails 8.1, API-only

**Auth** has two paths, both resolved in `ApplicationController#authenticate_user!`:
- `X-Api-Token` header — static token stored on `User`, checked **first** (used by the extension)
- `Authorization: Bearer <jwt>` — Devise-jwt flow (used by the web app)

Error handling is centralized: `rescue_from RecordNotFound` → 404 JSON,
`rescue_from RecordInvalid` → 422 with `full_messages`.

**Routes** (`config/routes.rb`): Devise mounted under `/api/v1/auth`. Main resources:
`recipes` (nested `ingredients`, `steps`), `collections` (+ `collection_recipes`),
`recipes/parse`, `parse_jobs/:id`, `search`, `settings`, `admin/users`, and a
`public` namespace (unauthenticated: profiles, recipes by slug, collections).

**Models:** `User`, `Recipe`, `Ingredient`, `Step`, `Tag`, `RecipeTag`, `Collection`,
`CollectionRecipe`, `ParseJob`, `JwtDenylist`.

### Recipe parse pipeline

`POST /api/v1/recipes/parse` (`RecipeParseController`) accepts four input modes,
orchestrated by `app/services/recipe_parser/orchestrator.rb`:

| Param | Source | Processing | Returns |
|---|---|---|---|
| `json_ld` | Extension already found JSON-LD | **Sync** — Normalizer → save | `{recipe_id}` |
| `html` | Extension sent raw HTML | **Sync** — JsonLdExtractor → Normalizer → save | `{recipe_id}` |
| `url` | Web app URL input | **Async** — Sidekiq job fetches + parses | `{job_id}` |
| `text` | Text paste | **Async** — Sidekiq job → Ollama LLM → parse | `{job_id}` |

The `Orchestrator` returns a `ParseResult` struct (`recipe_attrs`, `raw_ingredients`,
`steps`, `parse_confidence`, `parsed_format`, `warnings`, `error`, `page_text`).
`parse_confidence` is a 0–1 score: title/ingredients/steps (0.25 each) + timing (0.15)
+ image (0.10).

Parser chain (priority): JSON-LD → *(Microdata/RDFa/HTML heuristics are TODO stubs)*
→ text paste via Ollama. Service files: `fetcher`, `json_ld_extractor`,
`section_detector`, `normalizer`, `plain_text_parser`.

- `PlainTextParser` calls Ollama's `/api/chat` (`format:"json"`, `temperature:0`),
  extracts the JSON object, and rebuilds the result. Ingredient text is copied
  **verbatim**; numbered steps are split into individual entries.
- `og_image` request param is accepted as a fallback for `primary_image_url` when
  the JSON-LD has no image.

### Ingredient parsing

`IngredientParser::Parser.parse(raw_text)` (`app/services/ingredient_parser/parser.rb`,
plus `unit_registry` and `fraction_normalizer`) returns a struct with structured
quantity/unit/name fields. It is invoked:
- On initial save (both sync and async paths)
- On **every** `create`/`update` in `IngredientsController` — so editing `raw_text`
  always re-parses and keeps quantity/unit/name in sync.

Gram weights in parentheses (e.g. `2 cups (300g)`) are extracted into `weight_grams`
and shown as the **primary** measurement in the UI; volume units are reference.

### Frontend (`web/src/`)

- `lib/api.ts` — fetch wrapper; auth token injected via a getter set by the auth store
- `stores/authStore.ts` — Zustand + localStorage persistence; wires the token into the
  api client at import time
- `router.tsx` — all routes; `RequireAuth` / `RequireGuest` / `RequireAdmin` guards
- `layouts/AppLayout.tsx` — sidebar (desktop) + bottom tab bar (mobile). Uses explicit
  CSS classes in `index.css` with `@media` rules **rather than** Tailwind responsive
  variants — this is required for Tailwind v4 specificity; don't "fix" it back to `md:`
- Pages under `pages/public/` are unauthenticated; admin under `pages/admin/`

### Chrome extension (`extension/`)

MV3, no build step — load as unpacked from `extension/`.
- `content_scripts/recipe_extractor.js` is injected **on-demand** via
  `chrome.scripting.executeScript` when the popup opens — it is *not* a persistent
  content script.
- Auth uses `X-Api-Token` from `chrome.storage.sync` (configured in the Options page).
- Host permission is locked to `https://supperware.sathyasekaran.com`.
- Behavior: page with JSON-LD → extract in-page, send to API, save instantly.
  No JSON-LD → show a text-paste textarea; save with the source URL attached.

## Conventions & gotchas

- **Tests** (`api/spec/`) cover models, services (each parser), jobs, and request specs
  per controller. Keep request specs in `spec/requests/api/v1/...` mirroring routes.
- The Vite proxy allowlist and the `index.css` responsive pattern are the two "weird but
  intentional" things — see notes above.
- `supperware_backup.sql` at the repo root is a data backup, not part of the app.
- `docs/` holds non-normative notes and feature ideas, not specs.
