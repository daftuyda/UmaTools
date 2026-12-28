# UmaTools Architecture

## Overview

UmaTools is a multi-page static web suite with a small Vercel-hosted Python API. It intentionally avoids a framework runtime: each page loads shared browser modules and its own page controller directly from the deployment root.

The repository separates deployable files from maintenance code:

- `public/` is the complete static website and Vercel output directory.
- `api/` contains serverless FastAPI routes.
- `scripts/audit/` contains repository and browser compatibility checks.
- `scripts/build/` contains deterministic asset and data build steps.
- `scripts/data/` contains external data importers and generators.
- `tests/fixtures/` and `tests/unit/` separate test inputs from executable tests.
- `docs/guides/` and `docs/images/` separate maintained documentation from its diagrams.

## Public application

### Pages

Each `public/*.html` file is an independent entry point. Vercel clean URLs expose `public/optimizer.html` as `/optimizer`, for example. Absolute browser paths such as `/js/nav.js` and `/assets/skills_all.json` are resolved from `public/`.

Keeping page entry points at the top of `public/` makes static hosting, service-worker caching, clean URLs, and local previews predictable.

`/about` is the indexable project-information route for purpose, organization, local data and
privacy, credits, contribution, and community links. The generated `/guides` documentation hub and
its documents provide the maintained feature references, while the remaining top-level routes
provide the interactive tools and data references.

### Styling

`public/css/air.css` is the canonical stylesheet. It owns:

- design tokens and theme variables;
- shared page shells, navigation, footer, controls, cards, and dialogs;
- responsive and reduced-motion behavior;
- page-specific layouts where a component is unique to one tool.

The previous page-level stylesheets and Tailwind experiment were removed because no page loaded them. New styles should be added to the appropriate layer or clearly labelled page section in `air.css`.

### JavaScript

`public/js/` contains browser code in three broad groups:

- shared infrastructure such as navigation, themes, localization, tutorials, scrolling, skill details, and rating math;
- page controllers such as `optimizer.js`, `deck.js`, and `token-planner.js`;
- focused engines such as Team Trials scoring, OCR matching, and skill scoring.

Pages currently load source modules directly. Generated bundles were removed because no page referenced them. Do not reintroduce checked-in bundles unless the HTML is changed to consume them and the build owns their lifecycle.

### Shared UI rules

- Use the shared `main.container` shell and standard workspace heading.
- Use existing card, button, field, dialog, and race-configuration patterns before adding a new variant.
- Mount blocking dialogs to the viewport and keep their close controls keyboard accessible.
- Mark interactive skill names with `data-skill-name` or `data-skill-id` so the shared detail dialog works consistently.
- Preserve light, dark, OLED, mobile, and reduced-motion behavior.

### Service worker

`public/sw.js` precaches only files that exist in the deployed output. Increment `CACHE_VERSION` whenever a cached HTML, CSS, JavaScript, manifest, or brand asset changes.

## Data flow

Runtime data lives in `public/assets/` and is requested by browser code through `/assets/...` URLs. Important datasets include:

- `skills_all.json` and generated category/core subsets;
- `uma_data.json`;
- `support_card.json` and `support_hints.json`;
- `races.json` and acceleration compatibility data;
- rating badge, character, and support-card images.

Maintenance scripts write to `public/assets/` while keeping browser-facing URLs unchanged. PNG and WebP files with the same stem are intentional: WebP is preferred and PNG remains the compatibility fallback.

The scheduled workflow stages independent GameTora, GameWith and Global-master refreshes,
validates each complete pipeline, and commits successful outputs. Failed pipelines retain
previous data. `public/js/skill-data.js` shares requests, CSV parsing and master overlays
between calculator, optimizer and skills. Server changes serialize metadata and CSV reloads.
Master values override legacy values by ID while provider metadata enriches the records.
Compact master catalogs avoid downloading raw snapshot details for startup.

`npm run build:skills-core` also derives `skills_display.json` from `skills_all.json`.
The calculator, Skill Library, Accel Checker, deck, skill dialogs and Team Trials
use this smaller catalog for names, localized descriptions and conditions. They
can fall back to the full catalog. The optimizer starts with `skills_core.json`,
which also supplies costs for OCR. Global Team Trials loads the simulation tables
on demand. Regenerate both derived catalogs after updating the full skill data.

The OCR matcher indexes character counts and groups of two or three characters
when the dictionary changes. The matcher skips a candidate only if both
the distance and score tests must fail. It reuses word scores within one scan.

The service worker bounds runtime cache entries and bytes and attaches asynchronous writes
to fetch-event lifetimes. A failed precache install cannot replace the previous worker.
Runtime writes share a queue. It tracks response sizes in insertion order and reads the
stored sizes again on a worker restart, replacement or failed write.

The maintained Node importer is `scripts/data/gametora.js`. The isolated
`scripts/data/gametora-browser.py` Selenium implementation is retained only as a manual fallback
for data, including `career.json`, that the scheduled importer does not currently regenerate.
See `scripts/data/README.md` for ownership and setup details.

## API

`api/[...path].py` provides event endpoints and generated Open Graph images. Social previews use cache-versioned `/api/og/v1/:page.png` URLs, while the original query endpoint remains compatible. Image rendering loads only the bundled font and icon; event datasets are loaded lazily when an event endpoint is requested. `vercel.json` includes the required assets with the serverless function and rewrites versioned PNG URLs to the image endpoint.

The API reuses one background for social previews and draws each page on a copy.
It caches the encoded bodies of up to two master catalogs and four unfiltered skill
pages per process. Keys include the server, snapshot modification time and file size.
Search responses are generated per request.

## Build and validation

`npm run build` runs the following steps in order in one Node process. Each generator
also has a standalone package script.

1. Publish `docs/guides/*.md` as crawlable documents under `/guides` and copy referenced diagrams.
2. Parse `public/css/air.css` to catch invalid CSS.
3. Generate the skill catalogs and minify runtime JSON datasets in `public/assets/`.
4. Create missing WebP companions for raster images.
5. Generate compact master catalogs and stage the API runtime assets.

`scripts/build/generate-guides.js` owns the generated documentation hub, document pages, metadata,
structured data, internal document links, and public diagram copies. Edit the Markdown sources and
document metadata in the generator, then run `npm run build:guides`; do not hand-edit generated
HTML. The `check:guides` gate fails when source and published output differ.

Use `npm run check` for linting, unit tests, data/manifest parsing, markup and static-reference
validation, SEO metadata/schema/sitemap coverage, and route smoke tests. Lint runs first.
Independent read-only checks then run up to four at once and report in package order. Use
`npm run audit:lighthouse` when reviewing performance or major layout changes,
`npm run audit:responsive` to catch overflow, runtime, asset, and control-size regressions across
phone, tablet, and desktop viewports, and `npm run audit:ios` before changes that affect mobile
browser behavior. The audit tools serve and
inspect `public/`, not the repository root.

The local audit server negotiates Brotli or gzip. Smoke and regression tests use Brotli
quality 4. Lighthouse keeps quality 11 and runs each audit separately. Use
`LIGHTHOUSE_PAGES` to select a comma-separated subset of
`home,about,skills,hints,deck,optimizer,calculator,token-planner,guides`.
The responsive audit inspects up to six layouts at once. The keyboard and dialog
checks still run one at a time. Both audits close Chrome before removing their temporary
profiles.

`npm run test:smoke` starts an ephemeral local server with production-style clean URL resolution,
then requests every HTML entry point and the critical shared assets. It is included in
`npm run check` so broken routes are caught before deployment.

The same check pipeline validates required HTML document metadata, duplicate element IDs, and
every deployed JSON dataset or manifest. This catches malformed generated data and structural
markup errors without requiring a browser session.

## Maintenance rules

1. Keep deployable files under `public/`; keep tooling and documentation outside it.
2. Preserve public routes and absolute asset URLs when reorganizing source files.
3. Do not check in generated JavaScript bundles that are not consumed by pages.
4. Do not delete PNG/WebP pairs solely because their stems match.
5. Update the README and relevant technical document whenever behavior, ownership, data sources, or commands change.
6. Run the build, lint, tests, and a static reference check before merging a structural change.


Pull requests and pushes run `.github/workflows/check.yml` with Node 24 and Python 3.12.
Install `requirements-dev.txt` for API, downloader and Python lint/test dependencies.
The check gate includes schema validation and downloader regressions; browser regressions
cover URL injection, search races, keyboard focus and float32 scoring. The build also
creates compact master catalogs and stages API assets. Dependency audit commands are
`npm audit` and `python -m pip_audit -r requirements-dev.txt` (install pip-audit separately).
