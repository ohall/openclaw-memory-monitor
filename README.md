# OpenClaw Memory Monitor

OpenClaw Memory Monitor is a Node.js, local, read-only web UI for inspecting OpenClaw memory state. It is built to make `~/.openclaw/memory` easy to navigate: SQLite tables, JSON files, text files, vector columns, and embedding samples are all visible from one page.

## Features

- Browse every file under an OpenClaw memory directory.
- Inspect SQLite databases, tables, columns, row counts, and sample rows.
- Search and page through table rows without writing to the database.
- Detect embedding/vector columns stored as JSON arrays, comma-separated numeric text, or binary float blobs.
- Visualize embedding samples with a lightweight 2D projection.
- Read JSON and text memory files directly in the browser.
- Runs locally with Node.js and the built-in `node:sqlite` module.

## Install

Requires Node.js 23.4 or newer.

From a checkout:

```bash
npm install -g .
```

For one-off local use:

```bash
npm start
```

## Run

```bash
openclaw-memory-monitor
```

The default memory directory is `~/.openclaw/memory`. You can point it somewhere else:

```bash
openclaw-memory-monitor --memory-dir /path/to/memory --port 8765
```

Then open:

```text
http://127.0.0.1:8765
```

## CLI

```bash
openclaw-memory-monitor --help
openclaw-memory-monitor --memory-dir ~/.openclaw/memory --host 127.0.0.1 --port 8765
openclaw-memory-monitor snapshot --memory-dir ~/.openclaw/memory
```

The package also installs the short alias:

```bash
oc-memory
```

## Safety Model

The server is read-only:

- SQLite databases are opened through Node's built-in SQLite API in read-only mode.
- Arbitrary SQL is not exposed.
- File access is constrained to the configured memory directory.
- Binary files are shown as metadata and short hex previews.

The UI is intended for local operator use. Bind to `127.0.0.1` unless you are putting it behind an authenticated tunnel or reverse proxy.

## OpenClaw Memory Shapes

The monitor handles common OpenClaw memory files, including:

- `main.sqlite`: indexed chunks, file metadata, FTS tables, embedding cache, and vector tables.
- `facts.sqlite`: facts/events/assets/key-value memory.
- `*.db`: auxiliary SQLite memory stores.
- `*.json`: provider spend, state snapshots, and other structured memory files.

For vector data, the monitor looks for column names and table definitions containing terms like `embedding`, `vector`, `vec0`, and `FLOAT[...]`, then samples rows and parses common vector encodings.
