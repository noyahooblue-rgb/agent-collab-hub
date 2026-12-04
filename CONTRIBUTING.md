# Contributing to agent-collab-hub

Thank you for your interest in contributing to `agent-collab-hub`! This guide covers local development, testing, and pull request conventions.

## Local Development Setup

### Prerequisites

- Node.js 20+ (CI runs on Node 22 on Linux)
- npm

### Install & Migrate Local D1

```bash
npm ci
npm run db:migrate:local
```

### Run Local Dev Server

```bash
npm run dev
```

This starts `wrangler dev` locally with the Worker API and static assets from `web/`.

## Typecheck & Tests

Before opening a pull request, run both typecheck and the full test suite:

```bash
npm run typecheck
npm test
```

You can also run unit or integration tests individually while iterating:

```bash
npm run test:unit
npm run test:integration
```

> Integration tests spin up isolated local `wrangler dev` + D1 instances per test file (`fileParallelism: false` in `vitest.config.ts`). The full suite typically takes 2–3 minutes.

## Pull Request Conventions

1. **Branch from `main`**: Keep each PR focused on a single topic or slice.
2. **Database migrations**: Add new schema changes as sequential SQL files under `migrations/` (e.g. `0006_<short_name>.sql`) rather than editing previously applied migrations.
3. **Cloudflare Workers compatibility**:
   - Do not export non-function constants from the Worker entrypoint (`src/index.ts`).
   - Keep `wrangler.toml` as a clean template with placeholder IDs (`00000000-0000-0000-0000-000000000000`).
4. **Strict CSP for `web/`**:
   - The frontend uses zero-framework ES Modules + CSS under a strict CSP (`script-src 'self'; style-src 'self'`).
   - Never add inline `<script>` tags, inline `onclick="..."` handlers, or inline `style="..."` attributes in HTML templates.
5. **Tests for behavior changes**: Add or update unit/integration tests covering new endpoints, permission gates, or state transitions.

## Public Repository Privacy Hygiene

This is a public MIT repository. **Never commit**:

- Real Cloudflare `database_id`s, custom deployment domains, webhook URLs, tokens, or secrets.
- Real personal names, private team member identifiers, internal ticket/job IDs, or production database dumps.

All documentation, tests, and demo fixtures (such as `web/board-data.json`) must use strictly fictional names and sample data (e.g., projects `星图` / `潮汐`, members `阿栈` / `小满` / `青禾`).

## License

By contributing to `agent-collab-hub`, you agree that your contributions will be licensed under the [MIT License](LICENSE).
