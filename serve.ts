// Workflow Inspector — local server.
// Serves the canvas app and a small repo-integration API.
//
// Repo root: by default the PARENT of this folder (drop workflow-inspector/
// into any repo and it inspects that repo). Override with WF_ROOT=/path.
//
// Security: binds 127.0.0.1 only; file reads are jailed to the repo root
// (lexically AND via realpath, so symlinks can't escape); Host/Origin guards
// block DNS-rebinding and cross-origin mutations; the only writable paths are
// workflow.canvas.json and workflow.baseline.json inside this folder. No
// shell execution.

import { join, resolve, sep } from "node:path";
import { existsSync, realpathSync } from "node:fs";
import { computeDiff } from "./diff";

const DIR = import.meta.dir;
const ROOT = resolve(process.env.WF_ROOT || resolve(DIR, ".."));
const WORKFLOW = join(DIR, "workflow.canvas.json");
const BASELINE = join(DIR, "workflow.baseline.json");
const PORT = Number(process.env.PORT || 4747);
const MAX_PREVIEW_BYTES = 262144;

const build = await Bun.build({
  entrypoints: [join(DIR, "app.tsx")],
  target: "browser",
  minify: false,
});
if (!build.success) {
  console.error("Bundle failed:", build.logs);
  process.exit(1);
}
const appJs = await build.outputs[0].text();
const indexHtml = await Bun.file(join(DIR, "index.html")).text();

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

// Resolve a repo-relative path inside ROOT or return null.
// Jail is enforced twice: lexically (no .., no absolute, prefix check) and
// physically (realpath — a symlink under ROOT pointing outside it is rejected).
const REAL_ROOT = realpathSync(ROOT);
function safeResolve(p: string): string | null {
  if (!p || p.startsWith("/") || p.startsWith("~") || /^[A-Za-z]:/.test(p)) return null;
  if (p.split(/[\\/]/).includes("..")) return null;
  const abs = resolve(ROOT, p);
  if (abs !== ROOT && !abs.startsWith(ROOT + sep)) return null;
  try {
    const real = realpathSync(abs);
    if (real !== REAL_ROOT && !real.startsWith(REAL_ROOT + sep)) return null;
  } catch {
    // Path doesn't exist (yet) — lexical checks already passed; existence
    // checks downstream will report false. Nothing to follow, nothing to leak.
  }
  return abs;
}

const NODE_TYPES = new Set(["question", "search", "skill", "analyze", "branch", "output"]);
function validWorkflow(data: any): string | null {
  if (!data || typeof data !== "object") return "not an object";
  if (data.format !== "workflow-canvas/v2") return "format must be workflow-canvas/v2";
  if (!Array.isArray(data.nodes) || !Array.isArray(data.edges)) return "nodes/edges must be arrays";
  const ids = new Set<string>();
  for (const n of data.nodes) {
    if (typeof n?.id !== "string" || !n.id) return "node missing string id";
    if (ids.has(n.id)) return `duplicate node id ${n.id}`;
    ids.add(n.id);
    if (!NODE_TYPES.has(n.type)) return `node ${n.id} has unknown type ${n.type}`;
    if (!Number.isFinite(Number(n.x)) || !Number.isFinite(Number(n.y))) return `node ${n.id} has non-numeric position`;
  }
  for (const e of data.edges) {
    if (!ids.has(String(e.from)) || !ids.has(String(e.to))) return `edge ${e.id} references unknown node`;
  }
  return null;
}

async function readJsonFile(path: string): Promise<Response> {
  const f = Bun.file(path);
  if (!(await f.exists())) return json({ error: "not found" }, 404);
  return new Response(await f.text(), { headers: { "Content-Type": "application/json" } });
}

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: PORT,
  async fetch(req) {
    const url = new URL(req.url);
    const { pathname } = url;

    // DNS-rebinding guard: a hostile page can point its own hostname at
    // 127.0.0.1 and become same-origin — the Host header exposes that.
    const host = req.headers.get("host") || "";
    if (host !== `127.0.0.1:${PORT}` && host !== `localhost:${PORT}`)
      return json({ error: "forbidden host" }, 403);
    // CSRF guard on mutations: cross-origin pages may fire simple POSTs whose
    // side effects run even though the response is opaque.
    const origin = req.headers.get("origin");
    if (req.method !== "GET" && origin && origin !== `http://127.0.0.1:${PORT}` && origin !== `http://localhost:${PORT}`)
      return json({ error: "forbidden origin" }, 403);
    if (req.method !== "GET" && Number(req.headers.get("content-length") || 0) > 5_000_000)
      return json({ error: "body too large" }, 413);

    if (req.method === "GET" && pathname === "/")
      return new Response(indexHtml, { headers: { "Content-Type": "text/html" } });
    if (req.method === "GET" && pathname === "/app.js")
      return new Response(appJs, { headers: { "Content-Type": "text/javascript" } });

    if (pathname === "/api/workflow") {
      if (req.method === "GET") return readJsonFile(WORKFLOW);
      if (req.method === "PUT") {
        let data: any;
        try {
          data = await req.json();
        } catch {
          return json({ error: "invalid JSON" }, 400);
        }
        const err = validWorkflow(data);
        if (err) return json({ error: err }, 422);
        await Bun.write(WORKFLOW, JSON.stringify(data, null, 2) + "\n");
        return json({ ok: true });
      }
    }

    if (req.method === "GET" && pathname === "/api/baseline") return readJsonFile(BASELINE);

    // Server-side derived status — same engine the UI uses, so agents (and
    // curl) can see pending changes without running a browser.
    if (req.method === "GET" && pathname === "/api/diff") {
      const wf = Bun.file(WORKFLOW);
      if (!(await wf.exists())) return json({ error: "no workflow" }, 404);
      const bf = Bun.file(BASELINE);
      try {
        const current = await wf.json();
        const baseline = (await bf.exists()) ? await bf.json() : null;
        return json({ hasBaseline: !!baseline, ...computeDiff(baseline, current.nodes || [], current.edges || []) });
      } catch {
        return json({ error: "workflow or baseline JSON is corrupted" }, 422);
      }
    }

    if (req.method === "POST" && pathname === "/api/baseline/accept") {
      const f = Bun.file(WORKFLOW);
      if (!(await f.exists())) return json({ error: "no workflow to accept" }, 404);
      await Bun.write(BASELINE, await f.text());
      return json({ ok: true });
    }

    if (req.method === "POST" && pathname === "/api/files/check") {
      let body: any;
      try {
        body = await req.json();
      } catch {
        return json({ error: "invalid JSON" }, 400);
      }
      if (!Array.isArray(body?.paths)) return json({ error: "paths must be an array" }, 422);
      const exists: Record<string, boolean> = {};
      for (const p of body.paths.slice(0, 500)) {
        const abs = safeResolve(String(p));
        exists[String(p)] = abs ? existsSync(abs) : false;
      }
      return json({ exists });
    }

    if (req.method === "GET" && pathname === "/api/files/read") {
      const p = url.searchParams.get("path") || "";
      const abs = safeResolve(p);
      if (!abs) return json({ error: "path outside repo root" }, 400);
      const f = Bun.file(abs);
      if (!(await f.exists())) return json({ error: "not found" }, 404);
      if (f.size > MAX_PREVIEW_BYTES) return json({ error: `file too large for preview (${f.size} bytes)` }, 413);
      return json({ path: p, content: await f.text() });
    }

    return json({ error: "not found" }, 404);
  },
});

console.log(`Workflow Inspector → http://127.0.0.1:${server.port}  (repo root: ${ROOT})`);
