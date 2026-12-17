-- Pipeline container schema -- the shape of the LOCAL data vessel an Op mints on your machine.
-- This file is public (it's structure, not data). The real DB lives at
--   ~/.cue/containers/pipeline/data.db
-- minted locally, bound to your root, nukeable. No real data, no keys, ever live in this repo.

CREATE TABLE IF NOT EXISTS items (
    id            TEXT PRIMARY KEY,
    title         TEXT NOT NULL,
    source        TEXT NOT NULL,
    absolute_date TEXT,
    day_offset    INTEGER,
    time          TEXT,
    source_id     TEXT,
    status        TEXT NOT NULL DEFAULT 'active',
    context_ref   TEXT,
    window_start  TEXT,
    window_end    TEXT,
    tentative     INTEGER NOT NULL DEFAULT 0,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_items_day_offset ON items(day_offset);
CREATE INDEX IF NOT EXISTS idx_items_absolute_date ON items(absolute_date);
CREATE INDEX IF NOT EXISTS idx_items_status ON items(status);

CREATE TABLE IF NOT EXISTS window_meta (
    singleton     INTEGER PRIMARY KEY CHECK (singleton = 1),
    anchor_date   TEXT NOT NULL,
    last_roll_at  TEXT NOT NULL,
    tz            TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notes (
    id            TEXT PRIMARY KEY,
    node_type     TEXT NOT NULL,
    node_id       TEXT NOT NULL,
    author        TEXT NOT NULL,
    body          TEXT NOT NULL,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    via           TEXT           -- gate-stamped provenance (who/which connection willed it); NULL = older/untracked, trusted
);
CREATE INDEX IF NOT EXISTS idx_notes_node ON notes(node_type, node_id);

CREATE TABLE IF NOT EXISTS routines (
    id            TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    sort_order    INTEGER NOT NULL DEFAULT 0,
    muted         INTEGER NOT NULL DEFAULT 0,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS routine_entries (
    id            TEXT PRIMARY KEY,
    routine_id    TEXT NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
    date          TEXT NOT NULL,
    state         TEXT NOT NULL,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_routine_entries_routine ON routine_entries(routine_id);
