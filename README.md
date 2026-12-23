# Pipeline

**Your day as one board** — projects, routines, notes, and the movement across them. Pipeline is
the shared-surface dashboard for the CueVault system, and it is **Op #1**: the reference
implementation every other Op (schedule, remember, plan, partner dashboards) is cut from.

Live sample: **[nickcottrell.github.io/pipeline](https://nickcottrell.github.io/pipeline/)**

---

## The one idea: an Op is a tool you plug your data into

Pipeline deploys as a plain static site that ships **sample data** (`data/substrate.json`) — a
fanciful board so you can see the shape with zero setup. That is the whole tool. It holds no data
and no keys.

To see **your** data, you **pair** it to your running CueVault runtime. Paired, the sample is
replaced by your live board, read straight off your machine. Unpair — or pull the card — and it
goes **dark**, back to the sample. The trust comes *from the emptiness*: the tool can't leak your
data because your data was never in it.

```
  sample view  ──pair──►  YOUR live board  ──unpair / card out──►  sample view
  (ships here)            (from your node)                         (dark again)
```

This is the SaaS inversion. The hosted thing is inert furniture; the value — your substrate — lives
on your runtime and flows only over a live, origin-bound pairing you control.

---

## Two ways to run it

### 1. Just look (no setup)

Open **[the live sample](https://nickcottrell.github.io/pipeline/)**, or serve this repo locally:

```
python3 -m http.server 8080      # then open http://localhost:8080
```

You get the full dashboard driven by the bundled sample substrate. Everything renders; nothing is
real. This is the "imagine your data here" view.

### 2. Use it with your data (needs the runtime)

Pipeline with your real board is a client/server app like any other: the **surface** is this static
site, and the **backend** is the **CueVault runtime** (the `cue` node). The runtime is a normal
requirement — the same way a web app needs its API server, Pipeline needs the runtime running and
paired to show live data. No runtime, no live board; just the sample.

**Prerequisites**

- The **CueVault runtime** (`cue` node) running locally — it serves the gate at
  `http://localhost:8200` by default.
- A **minted container** for Pipeline on your machine (your real board + its deed). See
  [`container/MINT.md`](container/MINT.md).

**Quick start**

```
# 1. Start your runtime (the cue node / CueVault relay).
#    It serves the gate at http://localhost:8200.

# 2. Mint this Op's data container (one time):
cue op mint pipeline        # create + sign ~/.cue/containers/pipeline/
cue op on   pipeline        # flip the integration ON (Jeff's switch)

# 3. Open Pipeline (the live sample URL, or your local copy).

# 4. Pair the window:
#    - Click the "Pair" pill, top-right.
#    - Enter your node's Server (e.g. localhost:8200) and the 4-char
#      pairing code from the node's TUI.
#    - Connect. The pill turns "Paired" and the sample swaps for YOUR board.
```

From the browser console you can pair without the dialog:

```
cuePair('BPG7', 'http://localhost:8200')   // code from the node TUI
```

Once paired, Pipeline reads your live substrate and writes changes back through the runtime
(reorder, rename, notes, slider moves, routine states). **Push** banks a snapshot to your pool.

---

## How it fits together

Pipeline is one surface in a **node-based system**. Each node is a separate repo, deployed
independently, talking over one contract — the `substrate.json` seam.

```
  ENGINE                 GATE                    SURFACE
  (composes the      →   (cue node :8200,    →   (this repo, on Pages)
   substrate from        pairs + serves the      reads /substrate,
   your container)       seam, proxies /api)     writes via /engine
        |                       |                       |
        +──────── one substrate.json contract ──────────+
```

- The **engine** reads your container and composes the board into one substrate document.
- The **gate** (the `cue` node / runtime) authenticates the pairing, enforces the data boundary,
  serves the substrate (`GET /substrate`), and replays surface mutations against the engine
  (`POST /engine`). It also fronts the model (`/v1/chat/completions`), takes, and the pool.
- The **surface** (this repo) renders the substrate and sends user actions back through the gate.
  It is deliberately dumb: it owns no data, only the view.

The surface talks to the runtime over a small, stable set of endpoints: `/health`, `/substrate`,
`/engine` (which replays `/api/tracks`, `/api/routines`, `/api/notes`, …), `/take`, `/takes`,
`/vpool`, and the model endpoint. All of them require a valid pairing.

---

## The data boundary (openness is the point)

The code is wide open on purpose — the moat is **access**, not obscurity. A paired surface reaches
your Pipeline data **only** when all three gates hold:

| Gate | Standard term | Fail |
|---|---|---|
| **Paired** | a CA-issued, origin-bound capability cert | `401 not paired` |
| **Container valid** | a locally-minted, root-bound data vessel | `409 — mint a container` |
| **Integration ON** | an authorization toggle you hold (Jeff's switch) | `403 — Jeff said no` |

Pairing says *you may ask*; the toggle says *Jeff will answer*. One Ed25519 root under all of it.
Pull the card and every gate fails at once — the surface bricks and the sample returns. That is the
kill switch working, not breaking. Full recipe: [`container/MINT.md`](container/MINT.md).

**Public (this repo):** the SPA, `container/schema.sql`, the sample board, the recipe.
**Local only:** your `~/.cue/containers/pipeline/` (real `data.db` + `mint.json`) and your root key
on the card. Nothing real is here, so nothing here can leak.

---

## What's in the repo

```
index.html              the dashboard surface (onstage) + its backstage/substrate view
static/
  css/pipeline.css      layout + the single container-query breakpoint (34rem)
  js/pipeline.js        render + the live runtime client (pair, read, write, pool)
  js/cue-pair.js        the pairing pill + modal (Server + 4-char code)
  js/spectra-theme-loader.js   live VRGB design tokens (degrades with no backend)
  js/substrate-date.js, js/takes.js, js/pipeline-sound.js
data/substrate.json     the SAMPLE substrate — synthetic; no real data ever ships here
container/
  MINT.md               how to mint, toggle, and nuke your local data container
  schema.sql            the container's SQLite schema (your board's shape)
benchmarks/             the Pipeline eval suite (fixed fixture in, graded answers out)
```

Design system: **Haberdash** (via CDN) for layout primitives, **Spectra** for live theme tokens.
Both degrade gracefully when there's no backend, so the sample always renders.

---

## Onstage vs backstage

Pipeline has two views of the same board, toggled by the dock bottom-left:

- **Onstage** — the styled, polished dashboard. The product surface.
- **Backstage** — the same board with the style turned off: raw substrate fields as gray metadata,
  notes as editable panels, explicit up/down reordering. "The closet with the lights on." It is
  where the structure is made legible, not pretty.

---

## Deploy

GitHub Pages from `main` (repo root; `.nojekyll` is present). The tool resolves to `/pipeline/`.
Any surface change is live after a hard-reload — there is no build step.

## Benchmarks

`benchmarks/` is the Pipeline eval suite: fixed queries against the sample substrate, graded by a
dumb deterministic rule (contains an expected token, forbids a leaked one — the suite never asks a
model to judge a model). Pair the tool to grade against your own board. See
[`benchmarks/README.md`](benchmarks/README.md).
