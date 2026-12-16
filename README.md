# pipeline

The **pipeline** shared-surface dashboard — the board, tracks, notes, sliders.

An **op is a tool**: this deploys as a static site shipping SAMPLE data (`data/substrate.json`)
— "imagine your data here." PAIR it to your Jeff relay (the pairing dialog, top-right) and it
flips to YOUR live substrate; unpair and it goes back to the sample. The tool never holds your
data; the real substrate lives on your node and flows only over the live pairing.

- **`/` (root) serves the tool** — the dashboard with a bundled `data/substrate.json`.
  Paired, it reads live substrate from your node (`GET /substrate`) and can push takes to
  your vpool (`POST /take`). Live: `nickcottrell.github.io/pipeline/`.

Extracted from `maestro-js` (was `pipeline.html`) into its own repo + GitHub Pages deploy —
the per-App/Op pattern (cf. `scratch`, `wander`, `haberdash`). The private-brain pipeline node
(real `/api/`, the Flask dashboard at :5050) is the engine that composes the substrate; this is
the surface that drinks from it.

## What's here

- `index.html` — the dashboard (was `maestro-js/pipeline.html`)
- `static/…` — pipeline.css, pipeline.js, cue-pair.js (the pairing dialog), spectra-theme-loader.js, substrate-date.js, takes.js
- `data/substrate.json` — the sample substrate (synthetic data; no real data ever ships here)
- Haberdash via CDN; spectra theme loader falls back gracefully with no backend

## Deploy

GitHub Pages from `main` (root). The tool resolves to `/pipeline/`.
