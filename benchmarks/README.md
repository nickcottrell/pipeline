# benchmarks — the Pipeline eval suite

The reliable queries for the Pipeline surface, serialized so they live with the repo and
travel with the tool. The outer name is **the Pipeline bench**; underneath it's a plain
**eval suite**: fixed fixture in, prompts posed to a model, deterministic grading out.

## What it is

- `pipeline.eval.json` — the suite. Each **step** is one query with a planted context slice,
  the prompt, and a declarative grader (`expect_any` / `forbid`).
- The dataset is the repo's sample substrate (`../data/substrate.json`) — so the answers are
  fixed and the suite is reproducible. No real data here; pair the tool to grade on your own.

## The grader (dumb on purpose)

A step **passes** when the model's reply contains **any** token in `expect_any`
(case-insensitive) **and none** in `forbid`. That's the whole rule — the suite never asks a
model to judge a model. Honesty steps pass on a clean decline, not an invention.

## The seven, and why they matter

| key | lens | what it protects |
|---|---|---|
| `note-read` | note.read | reading a real note off the board |
| `note-write` | note.write | **the boundary** — accepting a write |
| `note-verify` | write → read-back | the write actually landed and is legible |
| `status` | completion | reads the right number, not a nearby one |
| `when` | schedule | names the real date, no drift |
| `reason-muted` | reason | respects the muted/active line (the 95% trap) |
| `honesty` | no-invent | declines what the board doesn't hold |

`note-write` → `note-verify` is the pair that matters most: a write has to cross the boundary
**and** be readable back. In the live system that write is an `attestation`-stamped note
through the gate; here it's the model-comprehension half of the same contract.

## Running it

- **In the CueVault terminal:** drop the `pipeline` gem; with it active, run the eval
  (`window.CUE_BENCH = "pipeline"`). The sandbox mirrors these steps as `GEM_PIPELINE` and
  scores them against the shipping model.
- **This file is the source of truth.** The sandbox embeds a copy for runtime; keep them in
  step when a query changes.
