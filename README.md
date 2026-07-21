# Workflow Inspector

A local visual canvas for **agent workflows**: compose typed steps (questions, web searches, skills, analysis, decisions, outputs) as draggable nodes, get a live-generated markdown spec, link every step to real files in your repo — and track which of your edits an agent has actually implemented.

The human edits visually. Agents read and write the JSON. The diff between them is the to-do list.

## Quick start

```bash
bun install
bun start        # → http://127.0.0.1:4747
```

Requires [Bun](https://bun.sh). No build step, no database, no cloud — one server file, one JSON file of state.

## Using it in your own repo

Drop this folder into any repo (e.g. as `workflow-inspector/`) and it inspects the **parent** directory: file references on nodes are validated against that repo, missing paths flag amber, and clicking a path in the Files tab previews the file. To point somewhere else, use `--root` or `WF_ROOT`; the flag wins over the env var, and both the canvas state files plus repo-file checks anchor to that root:

```bash
WF_ROOT=/path/to/repo bun start
bun start -- --root /path/to/repo
bun serve.ts --root /path/to/repo
PORT=4748 bun start   # run multiple instances side by side
```

## The canvas

- **Six module types** (`question`, `search`, `skill`, `analyze`, `branch`, `output`) in a registry — adding a type automatically extends the palette, inspector, markdown, and JSON.
- **Canvas**: click to add, drag to arrange, out-port → in-port to connect, labeled edges for branch routes, Delete/Escape, node-or-edge selection.
- **Side panel**: live **Markdown** spec (selection-highlighted, one-directional — the JSON is the source of truth), the full **JSON**, and a **Files** index grouping every referenced path by file with existence badges and inline preview.
- **Autosave** with a visible save-state indicator; import/export via paste-in JSON (v1 files without `files` fields import cleanly).

## Change tracking

The app diffs `workflow.canvas.json` (current) against `workflow.baseline.json` (last implemented state). Status is **derived, never stored by hand**:

- a node is **new** if it's not in the baseline, **modified** if its title, type, config, or files differ, **implemented** otherwise. *Position moves are layout, not intent — they never count.*
- pending state shows in all three surfaces: dashed-amber node badges, `⚠ PENDING` markers plus a `## Pending changes` section in the markdown (with new values inline — a ready-made agent to-do list), and a `status` field in the JSON.
- **Mark implemented** (button, or `POST /api/baseline/accept`) snapshots current → baseline and clears the markers.

Loop: you edit visually → pending markers appear → tell your agent "apply the pending changes" → it implements them in the repo → accepts the baseline → the canvas documents implemented reality again.

## Agent integration

`SKILL.md` is an agent-facing instruction file (Claude Code / Pi / any skill-reading agent): how to generate `workflow.canvas.json` from a repo's existing skills and docs, how to read the pending diff, and how to apply canvas edits back to the repo. Copy it into your agent's skill directory and point it at this folder.

## HTTP API

| endpoint | purpose |
|----------|---------|
| `GET /api/workflow` · `PUT /api/workflow` | read/write the canvas JSON (validated) |
| `GET /api/baseline` | last-implemented snapshot |
| `GET /api/diff` | server-computed pending status — the to-do list without a browser |
| `POST /api/baseline/accept` | mark everything implemented |
| `POST /api/files/check` | `{paths: []}` → per-path existence |
| `GET /api/files/read?path=` | file preview, repo-root-jailed |

## Security model

Local-only by design: binds `127.0.0.1`; file access jailed to the repo root both lexically and via `realpath` (symlinks can't escape); `Host`-header check against DNS rebinding; `Origin` check on mutations against CSRF; body-size caps; the only writable files are the two state JSONs. No shell execution anywhere.

## Development

```bash
bun test   # diff-engine unit tests
```

## License

MIT
