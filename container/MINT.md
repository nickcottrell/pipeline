# The Pipeline container — mint it on your side

This repo serves the **SPA** and ships the **blueprint**. It holds **no data and no keys**. Your
Pipeline data lives in a **container** you mint locally and can nuke at any time. This is the
reference pattern every Op follows.

## What the container is

A plain folder on your machine:

```
~/.cue/containers/pipeline/
  data.db     ← your board (SQLite, schema.sql). Real data. Never leaves your disk.
  mint.json   ← the deed: a CA-rooted record binding this container to YOUR root. A signature
                + your root's public name — no private key, nothing secret.
```

- **100% local, yours.** Not in this repo, not in any cloud.
- **Minted to be valid.** A container is only valid when `mint.json` verifies against the root you
  hold. Copy the folder to another machine (different root) → invalid. Rotate/burn your root → invalid.
- **Nukeable.** One command shreds it. Your local kill switch for the Op's data.

## Mint / toggle / nuke

```
cue op mint pipeline     # create + sign the container (card in slot = a real CA cert)
cue op on pipeline       # Jeff's switch: broadcast this Op's data to paired surfaces
cue op off pipeline      # Jeff said no — the data goes dark, pairing stays valid
cue op status pipeline   # container validity + toggle state
cue op nuke pipeline     # shred it, locally and totally
```

(The Jeff TUI exposes the same toggle as a switch.)

## Three gates, each with an honest answer

A paired surface reaches your Pipeline data **only** when all three hold:

| Gate | Standard term | Fail |
|---|---|---|
| **Paired** | a CA-issued, origin-bound capability cert | `401 not paired` |
| **Container valid** | a locally-minted, root-bound data vessel | `409 — mint a container` |
| **Integration ON** | an authorization toggle you hold (Jeff's switch) | `403 — Jeff said no` |

A cert can be perfectly valid and still refused by policy. Pairing says *you may ask*; the toggle
says *Jeff will answer*. One Ed25519 root under all of it.

## What's public vs local

- **Public (this repo):** the SPA, `container/schema.sql`, the fanciful sample board
  (`data/substrate.json`), this recipe. The template.
- **Local only:** `~/.cue/containers/pipeline/` (your real `data.db` + `mint.json`), your root key
  (held on the card). Nothing here can leak, because nothing real is here.

Retention / rotation (via CueSync) is a later layer — the container holds the line for now.
