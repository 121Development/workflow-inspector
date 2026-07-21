import React, { useState, useRef, useCallback, useMemo, useEffect } from "react";
import { createRoot } from "react-dom/client";

// Types and the baseline-diff engine live in diff.ts — shared with serve.ts
// so the server's GET /api/diff and the UI's pending indicators can never
// disagree.
import { computeDiff, nodeFiles, type NodeType, type WFEdge, type WFNode, type Workflow } from "./diff";

// ---------------------------------------------------------------------------
// Module type registry — add new module types here and everything else
// (palette, inspector, markdown, JSON) picks them up automatically.
// ---------------------------------------------------------------------------
const MODULES: Record<NodeType, { label: string; color: string; glyph: string; hint: string; defaults: Record<string, string> }> = {
  question: {
    label: "User questions",
    color: "#53C2E0",
    glyph: "◈",
    hint: "Ask the user for input",
    defaults: { questions: "What is the goal?\nWhat is the deadline?", notes: "" },
  },
  search: {
    label: "Web search",
    color: "#E0A653",
    glyph: "⌕",
    hint: "Fetch information from the web",
    defaults: { query: "", instructions: "Summarize the top findings." },
  },
  skill: {
    label: "Apply skill",
    color: "#A78BFA",
    glyph: "✦",
    hint: "Invoke a named skill / SOP",
    defaults: { skillName: "", instructions: "" },
  },
  analyze: {
    label: "LLM analysis",
    color: "#7BA7F0",
    glyph: "∴",
    hint: "Reason over gathered material",
    defaults: { instructions: "Analyze the collected inputs and extract key points." },
  },
  branch: {
    label: "Decision",
    color: "#E07B6A",
    glyph: "⑂",
    hint: "Route based on a condition",
    defaults: { condition: "Describe what decides the route. Label each outgoing connection." },
  },
  output: {
    label: "Output",
    color: "#6FCF97",
    glyph: "▣",
    hint: "Produce the final deliverable",
    defaults: { format: "Markdown report", instructions: "Compile everything into the final deliverable." },
  },
};

const NODE_W = 216;
const STAGE_W = 3600;
const STAGE_H = 2000;
let idCounter = 100;
const nextId = (p: string) => `${p}${++idCounter}`;

// Fix for the prototype's id-collision bug: after loading or importing a
// document, lift the counter above every numeric suffix already in use so
// newly added nodes/edges can never collide with existing ids.
function bumpIdCounter(nodes: WFNode[], edges: WFEdge[]) {
  let max = idCounter;
  [...nodes, ...edges].forEach((item) => {
    const m = /(\d+)$/.exec(item.id);
    if (m) max = Math.max(max, Number(m[1]));
  });
  idCounter = max;
}

// ---------------------------------------------------------------------------
// Seed workflow — used only when no server / no saved file exists
// ---------------------------------------------------------------------------
const seedNodes: WFNode[] = [
  { id: "n1", type: "question", title: "Client intake", x: 60, y: 90, files: [], config: { questions: "What is the scope of the assignment?\nWhich region does it concern?\nWhat is the deadline?", notes: "Ask one question at a time." } },
  { id: "n2", type: "search", title: "Background research", x: 380, y: 60, files: [], config: { query: "<client name> + <region> recent developments", instructions: "Collect 3–5 credible sources. Prefer primary sources." } },
  { id: "n3", type: "analyze", title: "Synthesize", x: 700, y: 150, files: [], config: { instructions: "Combine research and intake answers. Flag gaps and contradictions." } },
  { id: "n4", type: "output", title: "Draft report", x: 1020, y: 150, files: [], config: { format: "Markdown report", instructions: "Executive summary first, then findings, then open questions." } },
];
const seedEdges: WFEdge[] = [
  { id: "e1", from: "n1", to: "n2", label: "" },
  { id: "e2", from: "n2", to: "n3", label: "" },
  { id: "e3", from: "n3", to: "n4", label: "" },
];

// ---------------------------------------------------------------------------
// Ordering: Kahn topological sort, stable by canvas position
// ---------------------------------------------------------------------------
function orderNodes(nodes: WFNode[], edges: WFEdge[]): WFNode[] {
  const byId: Record<string, WFNode> = Object.fromEntries(nodes.map((n) => [n.id, n]));
  const incoming: Record<string, number> = {};
  const adj: Record<string, string[]> = {};
  nodes.forEach((n) => { incoming[n.id] = 0; adj[n.id] = []; });
  edges.forEach((e) => {
    if (byId[e.from] && byId[e.to]) { incoming[e.to]++; adj[e.from].push(e.to); }
  });
  const cmp = (a: string, b: string) => (byId[a].x - byId[b].x) || (byId[a].y - byId[b].y);
  const queue = nodes.map((n) => n.id).filter((id) => incoming[id] === 0).sort(cmp);
  const out: string[] = [];
  const seen = new Set<string>();
  while (queue.length) {
    const id = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    adj[id].sort(cmp).forEach((t) => { if (--incoming[t] === 0) queue.push(t); });
  }
  nodes.forEach((n) => { if (!seen.has(n.id)) out.push(n.id); }); // cycles / leftovers
  return out.map((id) => byId[id]);
}

// ---------------------------------------------------------------------------
// Markdown generation — returns [{ text, nodeId }] so the panel can highlight
// the section belonging to the selected node. Pending steps are marked, and a
// "## Pending changes" section at the end is the agent's to-do list.
// ---------------------------------------------------------------------------
function buildMarkdown(meta: { name: string; description: string }, nodes: WFNode[], edges: WFEdge[], diff: ReturnType<typeof computeDiff>, hasBaseline: boolean) {
  const lines: { text: string; nodeId: string | null }[] = [];
  const push = (text: string, nodeId: string | null = null) => lines.push({ text, nodeId });
  const ordered = orderNodes(nodes, edges);
  const stepNo: Record<string, number> = Object.fromEntries(ordered.map((n, i) => [n.id, i + 1]));

  push(`# Workflow: ${meta.name || "Untitled"}`);
  push("");
  if (meta.description) { push(meta.description); push(""); }
  push(`_${nodes.length} step${nodes.length === 1 ? "" : "s"}. Execute in order; follow branch labels where a decision step routes the flow._`);
  push("");
  push("## Steps");
  push("");

  ordered.forEach((n) => {
    const m = MODULES[n.type];
    const c = n.config || {};
    const id = n.id;
    const st = diff.status[id];
    const pendingTag = st === "new" ? " ⚠ PENDING (new)" : st === "modified" ? " ⚠ PENDING (modified)" : "";
    push(`### Step ${stepNo[id]} — ${n.title}  \`[${m.label}]\`${pendingTag}`, id);
    push("", id);

    if (n.type === "question") {
      push("Ask the user:", id);
      push("", id);
      (c.questions || "").split("\n").map((q) => q.trim()).filter(Boolean)
        .forEach((q, i) => push(`${i + 1}. ${q}`, id));
      if (c.notes) { push("", id); push(`Notes: ${c.notes}`, id); }
    } else if (n.type === "search") {
      push(`Search the web for: **${c.query || "<query>"}**`, id);
      if (c.instructions) { push("", id); push(c.instructions, id); }
    } else if (n.type === "skill") {
      push(`Invoke skill: **${c.skillName || "<skill name>"}**`, id);
      if (c.instructions) { push("", id); push(c.instructions, id); }
    } else if (n.type === "analyze") {
      push(c.instructions || "Analyze the inputs from the previous steps.", id);
    } else if (n.type === "branch") {
      push(c.condition || "Decide the route:", id);
    } else if (n.type === "output") {
      push(`Format: **${c.format || "unspecified"}**`, id);
      if (c.instructions) { push("", id); push(c.instructions, id); }
    }

    const nf = nodeFiles(n);
    if (nf.length) {
      push("", id);
      push(`Files: ${nf.map((f) => "`" + f + "`").join(", ")}`, id);
    }

    const outs = edges.filter((e) => e.from === id && stepNo[e.to]);
    if (outs.length) {
      push("", id);
      outs.forEach((e) => {
        const target = nodes.find((x) => x.id === e.to);
        const prefix = e.label ? `If **${e.label}**` : "Then";
        push(`→ ${prefix}: continue to Step ${stepNo[e.to]} — ${target?.title}`, id);
      });
    } else {
      push("", id);
      push("→ End of workflow.", id);
    }
    push("");
  });

  const fileMap: Record<string, number[]> = {};
  ordered.forEach((n) => nodeFiles(n).forEach((f) => { (fileMap[f] = fileMap[f] || []).push(stepNo[n.id]); }));
  const filePaths = Object.keys(fileMap).sort();
  if (filePaths.length) {
    push("## Referenced files");
    push("");
    filePaths.forEach((f) => push(`- \`${f}\` — step${fileMap[f].length > 1 ? "s" : ""} ${fileMap[f].join(", ")}`));
    push("");
  }

  // ----- Pending changes: the agent's to-do list -----
  if (hasBaseline && diff.pendingCount > 0) {
    const title = (id: string) => {
      const n = nodes.find((x) => x.id === id);
      return n ? `Step ${stepNo[id]} — ${n.title}` : id;
    };
    push("## Pending changes");
    push("");
    push("_Edits made on the canvas that are NOT yet implemented in the repo. Treat this as the agent to-do list; after implementing, mark implemented (baseline accept)._");
    push("");
    // For each changed field, show the NEW value (truncated) so the list is
    // actionable standalone — the agent shouldn't need the JSON for short edits.
    const newValue = (n: WFNode, field: string): string => {
      const raw = field === "title" ? n.title
        : field === "type" ? n.type
        : field === "files" ? nodeFiles(n).join(", ")
        : field.startsWith("config.") ? (n.config[field.slice(7)] || "")
        : "";
      const flat = raw.replace(/\s+/g, " ").trim();
      return flat.length > 80 ? flat.slice(0, 77) + "…" : flat;
    };
    ordered.forEach((n) => {
      if (diff.status[n.id] === "new") push(`- NEW: ${title(n.id)} \`[${MODULES[n.type].label}]\``, n.id);
      if (diff.status[n.id] === "modified")
        push(`- MODIFIED: ${title(n.id)} — ${(diff.fields[n.id] || []).map((f) => `${f} → "${newValue(n, f)}"`).join("; ")}`, n.id);
    });
    diff.deletedNodes.forEach((n) => push(`- DELETED: "${n.title}" \`[${MODULES[n.type]?.label || n.type}]\` — in baseline, removed from canvas`));
    diff.edgesAdded.forEach((e) => push(`- CONNECTION ADDED: ${title(e.from)} → ${title(e.to)}${e.label ? ` (label "${e.label}")` : ""}`));
    diff.edgesRemoved.forEach((e) => {
      const bt = (id: string) => nodes.find((x) => x.id === id)?.title || id;
      push(`- CONNECTION REMOVED: ${bt(e.from)} → ${bt(e.to)}${e.label ? ` (was "${e.label}")` : ""}`);
    });
    diff.edgesRelabeled.forEach(({ edge, was }) => push(`- RELABELED: ${title(edge.from)} → ${title(edge.to)} now "${edge.label}" (was "${was}")`));
    push("");
  } else if (hasBaseline) {
    push("_All steps implemented — canvas matches baseline._");
    push("");
  }
  return lines;
}

function buildJson(meta: { name: string; description: string }, nodes: WFNode[], edges: WFEdge[], diff: ReturnType<typeof computeDiff>, hasBaseline: boolean) {
  return JSON.stringify(
    {
      format: "workflow-canvas/v2",
      name: meta.name,
      description: meta.description,
      nodes: nodes.map((n) => ({
        id: n.id, type: n.type, title: n.title,
        x: Math.round(n.x), y: Math.round(n.y),
        files: nodeFiles(n), config: n.config,
        ...(hasBaseline ? { status: diff.status[n.id] || "implemented" } : {}),
      })),
      edges: edges.map(({ id, from, to, label }) => ({ id, from, to, label })),
    },
    null,
    2
  );
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------
function WorkflowCanvas() {
  const [meta, setMeta] = useState({ name: "Untitled workflow", description: "" });
  const [nodes, setNodes] = useState<WFNode[]>(seedNodes);
  const [edges, setEdges] = useState<WFEdge[]>(seedEdges);
  const [baseline, setBaseline] = useState<Workflow | null>(null);
  const [selNode, setSelNode] = useState<string | null>(null);
  const [selEdge, setSelEdge] = useState<string | null>(null);
  const [connectFrom, setConnectFrom] = useState<string | null>(null);
  const [tab, setTab] = useState("md");
  const [copied, setCopied] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [importText, setImportText] = useState("");
  const [importErr, setImportErr] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [serverless, setServerless] = useState(false);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [missing, setMissing] = useState<Set<string>>(new Set());
  const [preview, setPreview] = useState<{ path: string; content: string } | null>(null);
  const dragRef = useRef<any>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const saveTimer = useRef<any>(null);
  const checkTimer = useRef<any>(null);

  const diff = useMemo(() => computeDiff(baseline, nodes, edges), [baseline, nodes, edges]);
  const mdLines = useMemo(() => buildMarkdown(meta, nodes, edges, diff, !!baseline), [meta, nodes, edges, diff, baseline]);
  const mdText = useMemo(() => mdLines.map((l) => l.text).join("\n"), [mdLines]);
  const jsonText = useMemo(() => buildJson(meta, nodes, edges, diff, !!baseline), [meta, nodes, edges, diff, baseline]);
  const filesIndex = useMemo(() => {
    const ordered = orderNodes(nodes, edges);
    const stepNo: Record<string, number> = Object.fromEntries(ordered.map((n, i) => [n.id, i + 1]));
    const map: Record<string, { no: number; title: string; id: string }[]> = {};
    ordered.forEach((n) => nodeFiles(n).forEach((f) => { (map[f] = map[f] || []).push({ no: stepNo[n.id], title: n.title, id: n.id }); }));
    return Object.entries(map).sort((a, b) => a[0].localeCompare(b[0]));
  }, [nodes, edges]);

  // ------- load from server on mount -------
  useEffect(() => {
    (async () => {
      try {
        const r = await fetch("/api/workflow");
        if (r.ok) {
          const data = await r.json();
          const cleaned = cleanImport(data);
          setNodes(cleaned.nodes);
          setEdges(cleaned.edges);
          setMeta({ name: data.name || "Untitled workflow", description: data.description || "" });
          bumpIdCounter(cleaned.nodes, cleaned.edges);
        }
      } catch {
        setServerless(true);
      }
      // Baseline failing must not flip us into serverless mode — the workflow
      // API is demonstrably alive; we just run without change tracking.
      try {
        const b = await fetch("/api/baseline");
        if (b.ok) setBaseline(await b.json());
      } catch { /* no change tracking */ }
      setLoaded(true);
    })();
  }, []);

  // ------- autosave (debounced) -------
  useEffect(() => {
    if (!loaded || serverless) return;
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(async () => {
      setSaveState("saving");
      try {
        const r = await fetch("/api/workflow", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: jsonText,
        });
        setSaveState(r.ok ? "saved" : "error");
      } catch {
        setSaveState("error");
      }
    }, 800);
    return () => clearTimeout(saveTimer.current);
  }, [jsonText, loaded, serverless]);

  // ------- file existence checks (debounced) -------
  const allPaths = useMemo(() => [...new Set(nodes.flatMap(nodeFiles))].sort().join("\n"), [nodes]);
  useEffect(() => {
    if (!loaded || serverless || !allPaths) { setMissing(new Set()); return; }
    clearTimeout(checkTimer.current);
    checkTimer.current = setTimeout(async () => {
      try {
        const r = await fetch("/api/files/check", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ paths: allPaths.split("\n") }),
        });
        if (r.ok) {
          const { exists } = await r.json();
          setMissing(new Set(Object.entries(exists).filter(([, v]) => !v).map(([k]) => k)));
        }
      } catch { /* server gone; keep last known state */ }
    }, 600);
    return () => clearTimeout(checkTimer.current);
  }, [allPaths, loaded, serverless]);

  // ------- mark implemented (accept baseline) -------
  // Flush the debounced save first: accept snapshots the ON-DISK workflow, so
  // accepting inside the 800ms debounce window would baseline a stale state.
  const acceptBaseline = async () => {
    if (serverless) {
      setBaseline(JSON.parse(jsonText));
      return;
    }
    try {
      clearTimeout(saveTimer.current);
      setSaveState("saving");
      const put = await fetch("/api/workflow", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: jsonText,
      });
      setSaveState(put.ok ? "saved" : "error");
      if (!put.ok) return;
      const r = await fetch("/api/baseline/accept", { method: "POST" });
      if (r.ok) {
        const b = await fetch("/api/baseline");
        if (b.ok) setBaseline(await b.json());
      }
    } catch { /* ignore */ }
  };

  // ------- node ops -------
  const addNode = (type: NodeType) => {
    const el = canvasRef.current;
    const baseX = el ? el.scrollLeft + 80 : 80;
    const baseY = el ? el.scrollTop + 80 : 80;
    const n: WFNode = {
      id: nextId("n"),
      type,
      title: MODULES[type].label,
      x: baseX + Math.random() * 120,
      y: baseY + Math.random() * 120,
      files: [],
      config: { ...MODULES[type].defaults },
    };
    setNodes((ns) => [...ns, n]);
    setSelNode(n.id);
    setSelEdge(null);
  };

  const updateNode = (id: string, patch: Partial<WFNode>) =>
    setNodes((ns) => ns.map((n) => (n.id === id ? { ...n, ...patch } : n)));
  const updateConfig = (id: string, key: string, val: string) =>
    setNodes((ns) => ns.map((n) => (n.id === id ? { ...n, config: { ...n.config, [key]: val } } : n)));
  const deleteNode = (id: string) => {
    setNodes((ns) => ns.filter((n) => n.id !== id));
    setEdges((es) => es.filter((e) => e.from !== id && e.to !== id));
    if (selNode === id) setSelNode(null);
  };
  const deleteEdge = (id: string) => {
    setEdges((es) => es.filter((e) => e.id !== id));
    if (selEdge === id) setSelEdge(null);
  };

  // ------- dragging -------
  const onPointerMove = useCallback((e: PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    const dx = e.clientX - d.sx, dy = e.clientY - d.sy;
    if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true;
    setNodes((ns) => ns.map((n) => (n.id === d.id ? { ...n, x: Math.max(0, d.ox + dx), y: Math.max(0, d.oy + dy) } : n)));
  }, []);
  const onPointerUp = useCallback(() => {
    dragRef.current = null;
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerUp);
  }, [onPointerMove]);
  const onNodePointerDown = (e: React.PointerEvent, id: string) => {
    e.stopPropagation();
    const node = nodes.find((n) => n.id === id)!;
    dragRef.current = { id, sx: e.clientX, sy: e.clientY, ox: node.x, oy: node.y, moved: false };
    setSelNode(id);
    setSelEdge(null);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
  };

  // ------- connecting -------
  const onOutPort = (e: React.PointerEvent, id: string) => {
    e.stopPropagation();
    setConnectFrom(connectFrom === id ? null : id);
  };
  const onInPort = (e: React.PointerEvent, id: string) => {
    e.stopPropagation();
    if (!connectFrom || connectFrom === id) return;
    const exists = edges.some((x) => x.from === connectFrom && x.to === id);
    if (!exists) setEdges((es) => [...es, { id: nextId("e"), from: connectFrom, to: id, label: "" }]);
    setConnectFrom(null);
  };

  // ------- keyboard -------
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const t = (e.target as HTMLElement).tagName;
      if (t === "INPUT" || t === "TEXTAREA") return;
      if (e.key === "Delete" || e.key === "Backspace") {
        if (selNode) deleteNode(selNode);
        else if (selEdge) deleteEdge(selEdge);
      }
      if (e.key === "Escape") setConnectFrom(null);
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  });

  // ------- copy -------
  const copyOut = async () => {
    const text = tab === "md" ? mdText : tab === "json" ? jsonText : filesIndex.map(([f]) => f).join("\n");
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text; document.body.appendChild(ta); ta.select();
      document.execCommand("copy"); document.body.removeChild(ta);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  // ------- import (accepts v1: nodes without files default to []) -------
  function cleanImport(data: any): { nodes: WFNode[]; edges: WFEdge[] } {
    const coord = (v: any, fallback: number) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
    const seenIds = new Set<string>();
    const cleanNodes: WFNode[] = (data.nodes || [])
      .filter((n: any) => MODULES[n.type as NodeType] && !seenIds.has(String(n.id)) && (seenIds.add(String(n.id)), true))
      .map((n: any) => ({
        id: String(n.id), type: n.type, title: String(n.title || MODULES[n.type as NodeType].label),
        x: coord(n.x, 60), y: coord(n.y, 60),
        files: Array.isArray(n.files) ? n.files.map(String) : [],
        config: Object.fromEntries(
          Object.entries(n.config && typeof n.config === "object" ? n.config : { ...MODULES[n.type as NodeType].defaults })
            .map(([k, v]) => [k, String(v ?? "")])
        ),
      }));
    const ids = new Set(cleanNodes.map((n) => n.id));
    const seenPairs = new Set<string>();
    const cleanEdges: WFEdge[] = (data.edges || [])
      .filter((e: any) => ids.has(String(e.from)) && ids.has(String(e.to)))
      .filter((e: any) => {
        const key = `${String(e.from)} ${String(e.to)}`;
        if (seenPairs.has(key)) return false;
        seenPairs.add(key);
        return true;
      })
      .map((e: any) => ({ id: String(e.id || nextId("e")), from: String(e.from), to: String(e.to), label: String(e.label || "") }));
    return { nodes: cleanNodes, edges: cleanEdges };
  }
  const doImport = () => {
    try {
      const data = JSON.parse(importText);
      if (!Array.isArray(data.nodes) || !Array.isArray(data.edges)) throw new Error("Expected { nodes: [], edges: [] }");
      const cleaned = cleanImport(data);
      setNodes(cleaned.nodes); setEdges(cleaned.edges);
      setMeta({ name: data.name || "Imported workflow", description: data.description || "" });
      bumpIdCounter(cleaned.nodes, cleaned.edges);
      setSelNode(null); setSelEdge(null); setShowImport(false); setImportText(""); setImportErr("");
    } catch (err: any) {
      setImportErr(err.message);
    }
  };

  // ------- file preview -------
  const togglePreview = async (path: string) => {
    if (preview?.path === path) { setPreview(null); return; }
    if (serverless) return;
    try {
      const r = await fetch(`/api/files/read?path=${encodeURIComponent(path)}`);
      if (r.ok) {
        const data = await r.json();
        setPreview({ path, content: data.content });
      } else {
        const err = await r.json().catch(() => ({ error: r.statusText }));
        setPreview({ path, content: `⚠ ${err.error || "cannot read file"}` });
      }
    } catch { /* ignore */ }
  };

  // ------- geometry -------
  const portPos = (n: WFNode, side: "in" | "out") => ({ x: side === "out" ? n.x + NODE_W : n.x, y: n.y + 26 });
  const selectedNode = nodes.find((n) => n.id === selNode);
  const selectedEdge = edges.find((e) => e.id === selEdge);
  const nodeHasMissing = (n: WFNode) => nodeFiles(n).some((f) => missing.has(f));
  const saveLabel = serverless ? "local only" : saveState === "saving" ? "saving…" : saveState === "saved" ? "saved ✓" : saveState === "error" ? "save failed ⚠" : "";

  return (
    <div className="wf-root">
      <style>{`
        .wf-root { --ink:#0F1520; --panel:#161E2B; --line:#263143; --text:#D8DEE9; --dim:#7C8AA0; --warn:#E0A653;
          --paper:#F7F4EC; --paper-ink:#25292E; --paper-dim:#8A857A;
          display:flex; flex-direction:column; height:100vh; background:var(--ink); color:var(--text);
          font-family:'Avenir Next','Segoe UI',system-ui,sans-serif; font-size:14px; }
        .wf-root * { box-sizing:border-box; }
        .wf-mono { font-family:ui-monospace,'SF Mono','Cascadia Code',Menlo,monospace; }

        .wf-top { display:flex; align-items:center; gap:14px; padding:10px 16px; border-bottom:1px solid var(--line); background:var(--panel); }
        .wf-brand { font-weight:700; letter-spacing:.14em; font-size:11px; text-transform:uppercase; color:var(--dim); white-space:nowrap; }
        .wf-name { background:transparent; border:none; border-bottom:1px dashed var(--line); color:var(--text); font-size:16px; font-weight:600; padding:2px 4px; min-width:220px; outline:none; }
        .wf-name:focus { border-bottom-color:#53C2E0; }
        .wf-desc { flex:1; background:transparent; border:none; color:var(--dim); font-size:13px; padding:2px 4px; outline:none; min-width:120px; }
        .wf-btn { background:transparent; border:1px solid var(--line); color:var(--text); border-radius:6px; padding:6px 12px; font-size:12px; cursor:pointer; white-space:nowrap; }
        .wf-btn:hover { border-color:#53C2E0; color:#53C2E0; }
        .wf-save { font-size:11px; color:var(--dim); white-space:nowrap; min-width:70px; text-align:right; }
        .wf-save.err { color:#E07B6A; }
        .wf-pending-btn { background:#2a2416; border:1px solid #5a4a22; color:var(--warn); border-radius:6px; padding:6px 12px; font-size:12px; cursor:pointer; white-space:nowrap; }
        .wf-pending-btn:hover { border-color:var(--warn); }

        .wf-body { display:flex; flex:1; min-height:0; }
        .wf-left { width:196px; border-right:1px solid var(--line); background:var(--panel); display:flex; flex-direction:column; min-height:0; }
        .wf-left h3 { margin:0; padding:12px 14px 6px; font-size:10px; letter-spacing:.14em; text-transform:uppercase; color:var(--dim); }
        .wf-mod { display:flex; align-items:center; gap:10px; margin:4px 10px; padding:8px 10px; border:1px solid var(--line); border-radius:8px; cursor:pointer; background:rgba(255,255,255,.02); }
        .wf-mod:hover { border-color:var(--mc); }
        .wf-mod .g { width:22px; height:22px; border-radius:6px; display:flex; align-items:center; justify-content:center; font-size:13px; color:var(--ink); background:var(--mc); flex-shrink:0; }
        .wf-mod .t { font-size:12.5px; font-weight:600; line-height:1.15; }
        .wf-mod .h { font-size:10.5px; color:var(--dim); }

        .wf-inspector { border-top:1px solid var(--line); padding:12px 14px; overflow-y:auto; flex:1; min-height:0; }
        .wf-inspector label { display:block; font-size:10px; letter-spacing:.1em; text-transform:uppercase; color:var(--dim); margin:10px 0 4px; }
        .wf-inspector input, .wf-inspector textarea { width:100%; background:var(--ink); border:1px solid var(--line); border-radius:6px; color:var(--text); padding:6px 8px; font-size:12.5px; outline:none; font-family:inherit; }
        .wf-inspector textarea { resize:vertical; min-height:64px; }
        .wf-inspector input:focus, .wf-inspector textarea:focus { border-color:#53C2E0; }
        .wf-del { margin-top:12px; width:100%; background:transparent; border:1px solid #5b3038; color:#E07B6A; border-radius:6px; padding:6px; font-size:12px; cursor:pointer; }
        .wf-del:hover { background:#2a1a1e; }

        .wf-canvas { flex:1; position:relative; overflow:auto; background-image:radial-gradient(circle, #223048 1px, transparent 1px); background-size:26px 26px; }
        .wf-stage { position:relative; width:${STAGE_W}px; height:${STAGE_H}px; }
        .wf-node { position:absolute; width:${NODE_W}px; background:var(--panel); border:1px solid var(--line); border-left:3px solid var(--mc); border-radius:9px; cursor:grab; user-select:none; box-shadow:0 2px 10px rgba(0,0,0,.35); }
        .wf-node.sel { border-color:var(--mc); box-shadow:0 0 0 2px color-mix(in srgb, var(--mc) 45%, transparent), 0 4px 14px rgba(0,0,0,.45); }
        .wf-node.pending { border-style:dashed; border-color:var(--warn); }
        .wf-node .head { display:flex; align-items:center; gap:8px; padding:9px 12px 4px; }
        .wf-node .glyph { color:var(--mc); font-size:13px; }
        .wf-node .title { font-weight:600; font-size:13px; line-height:1.2; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
        .wf-node .type { padding:0 12px 9px 33px; font-size:10px; letter-spacing:.1em; text-transform:uppercase; color:var(--dim); }
        .wf-node .files { margin:0 12px 9px 33px; padding:2px 6px; display:inline-block; font-size:10px; color:var(--dim); border:1px solid var(--line); border-radius:4px; }
        .wf-node .files.miss { color:var(--warn); border-color:#5a4a22; }
        .wf-node .badge { margin:0 12px 9px 33px; padding:2px 6px; display:inline-block; font-size:10px; color:var(--warn); border:1px solid #5a4a22; border-radius:4px; background:#2a2416; }
        .wf-file { margin-bottom:12px; }
        .wf-file .path { font-weight:700; font-size:12px; border-bottom:1px solid #E3DECE; padding-bottom:3px; margin-bottom:4px; cursor:pointer; }
        .wf-file .path:hover { color:#C9A94E; }
        .wf-file .path.miss { color:#B0722E; }
        .wf-file .step { font-size:12px; color:#5A554A; padding:2px 0 2px 12px; cursor:pointer; border-radius:4px; }
        .wf-file .step:hover { color:#25292E; }
        .wf-file .step.on { background:#EFE6C8; box-shadow:inset 2px 0 0 #C9A94E; color:#25292E; }
        .wf-file pre { background:#EFEBDF; border:1px solid #E3DECE; border-radius:6px; padding:8px; font-size:10.5px; max-height:260px; overflow:auto; white-space:pre-wrap; word-break:break-word; }
        .wf-port { position:absolute; top:19px; width:14px; height:14px; border-radius:50%; background:var(--ink); border:2px solid var(--dim); cursor:crosshair; }
        .wf-port:hover { border-color:#53C2E0; background:#53C2E0; }
        .wf-port.in { left:-8px; }
        .wf-port.out { right:-8px; }
        .wf-port.arm { border-color:#E0A653; background:#E0A653; box-shadow:0 0 0 4px rgba(224,166,83,.25); }
        .wf-hint { position:sticky; top:10px; margin-left:12px; display:inline-block; background:#2a2416; border:1px solid #5a4a22; color:#E0A653; font-size:11.5px; padding:5px 10px; border-radius:6px; z-index:5; }

        .wf-right { width:400px; border-left:1px solid var(--line); background:var(--paper); color:var(--paper-ink); display:flex; flex-direction:column; min-height:0; }
        .wf-right .bar { display:flex; align-items:center; gap:6px; padding:8px 12px; border-bottom:1px solid #E3DECE; }
        .wf-tab { border:none; background:transparent; color:var(--paper-dim); font-size:12px; font-weight:600; padding:5px 10px; border-radius:6px; cursor:pointer; }
        .wf-tab.on { background:#25292E; color:#F7F4EC; }
        .wf-copy { margin-left:auto; border:1px solid #C9C3B2; background:transparent; color:var(--paper-ink); font-size:12px; padding:5px 12px; border-radius:6px; cursor:pointer; }
        .wf-copy:hover { border-color:#25292E; }
        .wf-doc { flex:1; overflow:auto; padding:16px 18px; font-size:12.5px; line-height:1.55; white-space:pre-wrap; word-break:break-word; }
        .wf-l { display:block; padding:0 6px; border-radius:3px; min-height:1.1em; }
        .wf-l.hl { background:#EFE6C8; box-shadow:inset 2px 0 0 #C9A94E; }

        .wf-modal { position:fixed; inset:0; background:rgba(10,14,20,.6); display:flex; align-items:center; justify-content:center; z-index:50; }
        .wf-modal .box { width:min(560px, 92vw); background:var(--panel); border:1px solid var(--line); border-radius:10px; padding:16px; }
        .wf-modal textarea { width:100%; height:220px; background:var(--ink); border:1px solid var(--line); border-radius:6px; color:var(--text); padding:8px; font-size:12px; }
        .wf-err { color:#E07B6A; font-size:12px; margin-top:6px; }

        @media (max-width: 900px) {
          .wf-body { flex-direction:column; }
          .wf-left { width:100%; flex-direction:row; overflow-x:auto; border-right:none; border-bottom:1px solid var(--line); }
          .wf-left h3 { display:none; }
          .wf-inspector { border-top:none; border-left:1px solid var(--line); min-width:240px; }
          .wf-right { width:100%; height:38vh; }
          .wf-canvas { min-height:42vh; }
        }
      `}</style>

      {/* Top bar */}
      <div className="wf-top">
        <span className="wf-brand">Flow / Spec</span>
        <input className="wf-name" value={meta.name} onChange={(e) => setMeta({ ...meta, name: e.target.value })} aria-label="Workflow name" />
        <input className="wf-desc" value={meta.description} placeholder="Purpose of this workflow…" onChange={(e) => setMeta({ ...meta, description: e.target.value })} aria-label="Workflow description" />
        <span className={`wf-save ${saveState === "error" ? "err" : ""}`}>{saveLabel}</span>
        {baseline && diff.pendingCount > 0 && (
          <button className="wf-pending-btn" onClick={acceptBaseline} title="Snapshot current state as implemented — clears pending markers">
            ⚠ {diff.pendingCount} pending — mark implemented
          </button>
        )}
        <button className="wf-btn" onClick={() => setShowImport(true)}>Import JSON</button>
        <button className="wf-btn" onClick={() => { setNodes([]); setEdges([]); setSelNode(null); setSelEdge(null); }}>Clear canvas</button>
      </div>

      <div className="wf-body">
        {/* Palette + inspector */}
        <div className="wf-left">
          <div>
            <h3>Modules</h3>
            {(Object.entries(MODULES) as [NodeType, typeof MODULES[NodeType]][]).map(([type, m]) => (
              <div key={type} className="wf-mod" style={{ "--mc": m.color } as React.CSSProperties} onClick={() => addNode(type)} title={`Add ${m.label}`}>
                <div className="g">{m.glyph}</div>
                <div>
                  <div className="t">{m.label}</div>
                  <div className="h">{m.hint}</div>
                </div>
              </div>
            ))}
          </div>

          <div className="wf-inspector">
            {selectedNode ? (
              <>
                <label>Step title</label>
                <input value={selectedNode.title} onChange={(e) => updateNode(selectedNode.id, { title: e.target.value })} />
                {selectedNode.type === "question" && (
                  <>
                    <label>Questions (one per line)</label>
                    <textarea value={selectedNode.config.questions} onChange={(e) => updateConfig(selectedNode.id, "questions", e.target.value)} />
                    <label>Notes</label>
                    <input value={selectedNode.config.notes} onChange={(e) => updateConfig(selectedNode.id, "notes", e.target.value)} />
                  </>
                )}
                {selectedNode.type === "search" && (
                  <>
                    <label>Search query</label>
                    <input value={selectedNode.config.query} onChange={(e) => updateConfig(selectedNode.id, "query", e.target.value)} />
                    <label>Instructions</label>
                    <textarea value={selectedNode.config.instructions} onChange={(e) => updateConfig(selectedNode.id, "instructions", e.target.value)} />
                  </>
                )}
                {selectedNode.type === "skill" && (
                  <>
                    <label>Skill name</label>
                    <input value={selectedNode.config.skillName} onChange={(e) => updateConfig(selectedNode.id, "skillName", e.target.value)} />
                    <label>Instructions</label>
                    <textarea value={selectedNode.config.instructions} onChange={(e) => updateConfig(selectedNode.id, "instructions", e.target.value)} />
                  </>
                )}
                {selectedNode.type === "analyze" && (
                  <>
                    <label>Instructions</label>
                    <textarea value={selectedNode.config.instructions} onChange={(e) => updateConfig(selectedNode.id, "instructions", e.target.value)} />
                  </>
                )}
                {selectedNode.type === "branch" && (
                  <>
                    <label>Decision rule</label>
                    <textarea value={selectedNode.config.condition} onChange={(e) => updateConfig(selectedNode.id, "condition", e.target.value)} />
                    <label style={{ color: "#8a94a8", textTransform: "none", letterSpacing: 0 }}>Tip: select an outgoing connection to label its route.</label>
                  </>
                )}
                {selectedNode.type === "output" && (
                  <>
                    <label>Format</label>
                    <input value={selectedNode.config.format} onChange={(e) => updateConfig(selectedNode.id, "format", e.target.value)} />
                    <label>Instructions</label>
                    <textarea value={selectedNode.config.instructions} onChange={(e) => updateConfig(selectedNode.id, "instructions", e.target.value)} />
                  </>
                )}
                <label>Referenced files (one per line)</label>
                <textarea
                  className="wf-mono"
                  style={{ minHeight: 46, fontSize: 11.5 }}
                  value={(selectedNode.files || []).join("\n")}
                  placeholder="skills/<Name>/SKILL.md"
                  onChange={(e) => updateNode(selectedNode.id, { files: e.target.value.split("\n") })}
                />
                {baseline && diff.status[selectedNode.id] && diff.status[selectedNode.id] !== "implemented" && (
                  <label style={{ color: "var(--warn)", textTransform: "none", letterSpacing: 0 }}>
                    Status: {diff.status[selectedNode.id]}{diff.fields[selectedNode.id] ? ` — ${diff.fields[selectedNode.id].join(", ")}` : ""}
                  </label>
                )}
                <button className="wf-del" onClick={() => deleteNode(selectedNode.id)}>Delete step</button>
              </>
            ) : selectedEdge ? (
              <>
                <label>Connection label (branch condition)</label>
                <input value={selectedEdge.label} placeholder="e.g. high risk" onChange={(e) => setEdges((es) => es.map((x) => (x.id === selectedEdge.id ? { ...x, label: e.target.value } : x)))} />
                <button className="wf-del" onClick={() => deleteEdge(selectedEdge.id)}>Delete connection</button>
              </>
            ) : (
              <div style={{ color: "var(--dim)", fontSize: 12, lineHeight: 1.6 }}>
                Click a module to add it. Drag steps to arrange. Click an <b>out</b> port (right), then an <b>in</b> port (left) to connect. Select a step or connection to edit it here.
                {baseline && <><br /><br />Dashed amber steps are <b>pending</b> — edited on the canvas but not yet implemented in the repo.</>}
              </div>
            )}
          </div>
        </div>

        {/* Canvas */}
        <div className="wf-canvas" ref={canvasRef} onPointerDown={() => { setSelNode(null); setSelEdge(null); setConnectFrom(null); }}>
          {connectFrom && <div className="wf-hint">Connecting from “{nodes.find((n) => n.id === connectFrom)?.title}” — click a target’s left port (Esc to cancel)</div>}
          <div className="wf-stage">
            <svg width={STAGE_W} height={STAGE_H} style={{ position: "absolute", inset: 0, pointerEvents: "none" }}>
              {edges.map((e) => {
                const a = nodes.find((n) => n.id === e.from);
                const b = nodes.find((n) => n.id === e.to);
                if (!a || !b) return null;
                const p1 = portPos(a, "out"), p2 = portPos(b, "in");
                const dx = Math.max(50, Math.abs(p2.x - p1.x) / 2);
                const d = `M ${p1.x} ${p1.y} C ${p1.x + dx} ${p1.y}, ${p2.x - dx} ${p2.y}, ${p2.x} ${p2.y}`;
                const sel = selEdge === e.id;
                const mx = (p1.x + p2.x) / 2, my = (p1.y + p2.y) / 2;
                return (
                  <g key={e.id}>
                    <path d={d} stroke="transparent" strokeWidth="14" fill="none" style={{ pointerEvents: "stroke", cursor: "pointer" }}
                      onPointerDown={(ev) => { ev.stopPropagation(); setSelEdge(e.id); setSelNode(null); }} />
                    <path d={d} stroke={sel ? "#53C2E0" : "#4A5A74"} strokeWidth={sel ? 2.5 : 1.8} fill="none" />
                    <circle cx={p2.x} cy={p2.y} r="3.2" fill={sel ? "#53C2E0" : "#4A5A74"} />
                    {e.label && (
                      <text x={mx} y={my - 6} textAnchor="middle" fontSize="11" fill="#E0A653" style={{ fontFamily: "ui-monospace, monospace" }}>
                        {e.label}
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>

            {nodes.map((n) => {
              const m = MODULES[n.type];
              const st = diff.status[n.id];
              const pending = baseline && st && st !== "implemented";
              return (
                <div key={n.id} className={`wf-node ${selNode === n.id ? "sel" : ""} ${pending ? "pending" : ""}`} style={{ left: n.x, top: n.y, "--mc": m.color } as React.CSSProperties}
                  onPointerDown={(e) => onNodePointerDown(e, n.id)}>
                  <div className="head">
                    <span className="glyph">{m.glyph}</span>
                    <span className="title">{n.title}</span>
                  </div>
                  <div className="type">{m.label}</div>
                  {pending && <div className="badge">● {st === "new" ? "pending — new" : "pending — edited"}</div>}
                  {nodeFiles(n).length > 0 && (
                    <div className={`files wf-mono ${nodeHasMissing(n) ? "miss" : ""}`} title={nodeFiles(n).map((f) => `${f}${missing.has(f) ? "  (missing)" : ""}`).join("\n")}>
                      ⎘ {nodeFiles(n).length} file{nodeFiles(n).length > 1 ? "s" : ""}{nodeHasMissing(n) ? " ⚠" : ""}
                    </div>
                  )}
                  <div className={`wf-port in ${connectFrom && connectFrom !== n.id ? "arm" : ""}`} onPointerDown={(e) => onInPort(e, n.id)} title="Input" />
                  <div className={`wf-port out ${connectFrom === n.id ? "arm" : ""}`} onPointerDown={(e) => onOutPort(e, n.id)} title="Output — click, then click a target input" />
                </div>
              );
            })}
          </div>
        </div>

        {/* Live document panel */}
        <div className="wf-right">
          <div className="bar">
            <button className={`wf-tab ${tab === "md" ? "on" : ""}`} onClick={() => setTab("md")}>Markdown</button>
            <button className={`wf-tab ${tab === "json" ? "on" : ""}`} onClick={() => setTab("json")}>JSON</button>
            <button className={`wf-tab ${tab === "files" ? "on" : ""}`} onClick={() => setTab("files")}>Files{filesIndex.length ? ` (${filesIndex.length})` : ""}</button>
            <button className="wf-copy" onClick={copyOut}>{copied ? "Copied ✓" : "Copy"}</button>
          </div>
          <div className="wf-doc wf-mono">
            {tab === "md" &&
              mdLines.map((l, i) => (
                <span key={i} className={`wf-l ${selNode && l.nodeId === selNode ? "hl" : ""}`}>{l.text || " "}</span>
              ))}
            {tab === "json" && <span className="wf-l">{jsonText}</span>}
            {tab === "files" && (
              filesIndex.length ? (
                filesIndex.map(([f, steps]) => (
                  <div key={f} className="wf-file">
                    <div className={`path ${missing.has(f) ? "miss" : ""}`} onClick={() => togglePreview(f)} title={missing.has(f) ? "Missing in repo" : "Click to preview"}>
                      {f}{missing.has(f) ? "  ⚠ missing" : ""}
                    </div>
                    {steps.map((s) => (
                      <div key={s.id} className={`step ${selNode === s.id ? "on" : ""}`} onClick={() => { setSelNode(s.id); setSelEdge(null); }}>
                        Step {s.no} — {s.title}
                      </div>
                    ))}
                    {preview?.path === f && <pre>{preview.content.slice(0, 20000)}</pre>}
                  </div>
                ))
              ) : (
                <span className="wf-l">No files referenced yet. Select a step and add paths under "Referenced files".</span>
              )
            )}
          </div>
        </div>
      </div>

      {/* Import modal */}
      {showImport && (
        <div className="wf-modal" onPointerDown={() => setShowImport(false)}>
          <div className="box" onPointerDown={(e) => e.stopPropagation()}>
            <div style={{ fontWeight: 700, marginBottom: 8 }}>Import workflow JSON</div>
            <textarea className="wf-mono" value={importText} onChange={(e) => setImportText(e.target.value)} placeholder='Paste a workflow-canvas/v1 or /v2 JSON export…' />
            {importErr && <div className="wf-err">{importErr}</div>}
            <div style={{ display: "flex", gap: 8, marginTop: 10, justifyContent: "flex-end" }}>
              <button className="wf-btn" onClick={() => setShowImport(false)}>Cancel</button>
              <button className="wf-btn" onClick={doImport}>Import</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<WorkflowCanvas />);
