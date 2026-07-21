# pipeline

The **pipeline** shared-surface dashboard — the board, tracks, notes, sliders.

- **`/` (root) is reserved for the production pipeline** (deployed later).
- **`/demo/` is the public demo** — the maestro-js lift of the dashboard with all
  `/api/*` calls replaced by in-memory mutations over a bundled `data/substrate.json`
  (no backend, no persistence past reload). Live: `nickcottrell.github.io/pipeline/demo/`.

A **Line One public-surface Op**, extracted from `maestro-js` (was `pipeline.html`)
into its own repo + GitHub Pages deploy — the per-App/Op pattern (cf. `scratch`,
`wander`, `haberdash`). The private-brain pipeline node (real `/api/`, the Flask
dashboard at :5050) is separate; this is only the demo face.

## What's here

- `demo/index.html` — the dashboard (was `maestro-js/pipeline.html`)
- `demo/static/…` — pipeline.css, pipeline.js, spectra-theme-loader.js, substrate-date.js, takes.js
- `demo/data/substrate.json` — the demo substrate (synthetic data)
- Haberdash via CDN; spectra theme loader falls back gracefully with no backend

## Deploy

GitHub Pages from `main` (root). Demo resolves to `/pipeline/demo/`; root stays
reserved. The manifest-driven Do menu points its `url_public` at the demo URL.
