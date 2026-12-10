# Documentation

Most documents are written in German (internal working notes). Start here.

## Orientation

| Document | Purpose |
|---|---|
| [codebase-map.md](codebase-map.md) | Architecture reference: stack, routing, modules, core flows, data, `window.*` contracts |
| [testing.md](testing.md) | How to run backend, frontend, browser, and rules checks |
| [frontend-build.md](frontend-build.md) | esbuild bundles, content-hash cache busting |
| [smoke-checklist.md](smoke-checklist.md) | Manual checks for behavior without automated tests |
| [brand.md](brand.md) | The mark, the lockup, tones, and where every icon file comes from |
| [ios-app.md](ios-app.md) | The iPhone app: Swift shell around `/app`, the web↔app bridge, checks, release |

## Product and design

[agent-mode.md](agent-mode.md) · [agent-delegation.md](agent-delegation.md) ·
[agent-work-log.md](agent-work-log.md) ·
[reasoning-policy.md](reasoning-policy.md) · [watch-evidence-model.md](watch-evidence-model.md) ·
[consensus-api.md](consensus-api.md)

## Research

[benchmark-plan.md](benchmark-plan.md) · [test-coverage-map.md](test-coverage-map.md)

## Operations

[analytics.md](analytics.md) · [error-alerts.md](error-alerts.md) · [db-read-optimizations.md](db-read-optimizations.md) ·
[google-integrations-setup.md](google-integrations-setup.md) ·
[seo-share-indexing-process.md](seo-share-indexing-process.md)

## Dated audits and reviews

Files with a date in their name (`*-2026-*.md`) are snapshots tied to the code at
that time, not current specifications. Internal audits and legal drafts are kept
out of the public repository.
