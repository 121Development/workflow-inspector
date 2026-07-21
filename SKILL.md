---
name: workflow-inspector
description: >
  Read and write workflow-canvas JSON files — visual workflow specs that map
  agent workflows (questions, web searches, skills, analysis, decisions,
  outputs) to a draggable node canvas with a generated markdown spec and
  baseline-diff change tracking. USE WHEN: map the repo to the canvas, populate
  the canvas, visualize this repo, show me the workflow, what's pending on the
  canvas, apply the pending changes, mark implemented. NOT FOR: executing
  workflows (the canvas specifies, agents execute) or n8n files.
---

# Workflow Inspector — agent instructions

The canvas app lives in the `workflow-inspector/` folder of the repo (start: `bun start` → http://127.0.0.1:4747). It renders `workflow.canvas.json` as draggable step nodes, generates a markdown spec, and diffs against `workflow.baseline.json` so user edits show as **pending** until an agent implements them. If the app isn't running, edit the two JSON files directly — same semantics.

## File format: workflow-canvas/v2

```json
{
  "format": "workflow-canvas/v2",
  "name": "Example flow",
  "description": "One sentence on what the workflow produces.",
  "nodes": [
    { "id": "intake", "type": "question", "title": "Client intake",
      "x": 60, "y": 60, "files": ["docs/intake-checklist.md"],
      "config": { "questions": "What is the scope?", "notes": "" } }
  ],
  "edges": [ { "id": "e-intake-research", "from": "intake", "to": "research", "label": "" } ]
}
```

| type | config fields | meaning |
|------|---------------|---------|
| `question` | `questions` (newline-separated), `notes` | gather answers from the user |
| `search` | `query`, `instructions` | fetch information from the web |
| `skill` | `skillName`, `instructions` | invoke a named skill / SOP |
| `analyze` | `instructions` | reason over gathered material |
| `branch` | `condition` | route the flow; outgoing edges carry `label` as the route |
| `output` | `format`, `instructions` | produce the deliverable |

`files` lists repo-relative paths (relative to the repo root the server jails to) that the step depends on. Every path must exist or be explicitly marked as planned in the node's instructions.

## Task: repo → canvas

1. Scan the repo's agent surfaces: skill files, command/prompt files, agent docs (`AGENTS.md`, `CLAUDE.md`), pipeline docs. Read frontmatter and enough body to know what each does.
2. Select, don't dump — a readable canvas holds ~10–20 nodes. Map the primary pipeline; name what you skipped.
3. One node per step; pick the type from what the step does. Ids are stable kebab-case slugs of the step's role (`brief`, `review-gate`) — never counters; the baseline diff and the user's layout key on them.
4. Set `files` on every repo-derived node to its source path(s); verify each exists before writing.
5. Infer edges only from documented sequences (numbered stages, "then run X"). Don't invent connections; unconnected nodes are fine. Branch/gate edges get non-empty labels. One edge per from→to pair — parallel edges collapse in the diff.
6. Layout left→right in execution order: `x` in ~320 steps from 60, rows ~250 apart (stage is 3600×2000).
7. Write `workflow.canvas.json` AND a byte-identical `workflow.baseline.json` — a fresh map starts fully implemented.
8. Tell the user what you mapped and skipped.

## Task: apply pending changes (canvas → repo)

1. Read both JSONs (or `GET /api/diff` for the computed verdict; the markdown panel's `## Pending changes` section is the same list human-phrased, with new values truncated to 80 chars — read the node's full config for longer edits).
2. The to-do list: **new** = node absent from baseline; **modified** = title/type/config/files differ (x/y moves are layout — skip); **deleted** = in baseline only; edge adds/removes/relabels = flow changes.
3. Implement each item with the smallest diff: update the files a node references; create files for new nodes and write the path back into the node's `files`; confirm with the user before deleting anything.
4. Accept the baseline: `POST /api/baseline/accept`, or copy `workflow.canvas.json` over `workflow.baseline.json`. Pending markers clear.
5. Report every file created or changed, mapped to its step.

## Rules

- The JSON is the source of truth; the markdown is generated, one direction only.
- Status is derived from the baseline diff — never hand-edit `status` fields.
- Baseline is updated by the implementer, not the editor: fresh map → identical baseline; implemented changes → accept afterward.
- Validate before writing: every edge endpoint matches a node id, every type is one of the six — invalid entries are silently dropped on import.
