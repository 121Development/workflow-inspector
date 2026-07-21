// Shared baseline-diff engine — used by both serve.ts (GET /api/diff) and
// app.tsx (live pending indicators). Status is DERIVED, never stored by hand.
// Position (x/y) and the persisted `status` field itself are layout/derived
// state: they never count toward pending.

export type NodeType = "question" | "search" | "skill" | "analyze" | "branch" | "output";
export type NodeStatus = "new" | "modified" | "implemented";

export interface WFNode {
  id: string;
  type: NodeType;
  title: string;
  x: number;
  y: number;
  files: string[];
  config: Record<string, string>;
  status?: NodeStatus;
}

export interface WFEdge {
  id: string;
  from: string;
  to: string;
  label: string;
}

export interface Workflow {
  format: "workflow-canvas/v2";
  name: string;
  description: string;
  nodes: WFNode[];
  edges: WFEdge[];
}

export interface DiffResult {
  status: Record<string, NodeStatus>;
  fields: Record<string, string[]>;
  deletedNodes: WFNode[];
  edgesAdded: WFEdge[];
  edgesRemoved: WFEdge[];
  edgesRelabeled: { edge: WFEdge; was: string }[];
  pendingCount: number;
}

export const nodeFiles = (n: Pick<WFNode, "files">) => (n.files || []).map((f) => f.trim()).filter(Boolean);

export function changedNodeFields(base: WFNode, cur: WFNode): string[] {
  const out: string[] = [];
  if (base.title !== cur.title) out.push("title");
  if (base.type !== cur.type) out.push("type");
  if (JSON.stringify(nodeFiles(base)) !== JSON.stringify(nodeFiles(cur))) out.push("files");
  const keys = new Set([...Object.keys(base.config || {}), ...Object.keys(cur.config || {})]);
  keys.forEach((k) => {
    if ((base.config?.[k] || "") !== (cur.config?.[k] || "")) out.push(`config.${k}`);
  });
  return out;
}

export function computeDiff(baseline: Workflow | null, nodes: WFNode[], edges: WFEdge[]): DiffResult {
  const empty: DiffResult = { status: {}, fields: {}, deletedNodes: [], edgesAdded: [], edgesRemoved: [], edgesRelabeled: [], pendingCount: 0 };
  // A hand-corrupted baseline (missing arrays) must degrade to "no change
  // tracking", never crash the caller.
  if (!baseline || !Array.isArray(baseline.nodes) || !Array.isArray(baseline.edges)) return empty;
  const bNodes = new Map(baseline.nodes.map((n) => [n.id, n]));
  const cNodes = new Map(nodes.map((n) => [n.id, n]));
  const status: Record<string, NodeStatus> = {};
  const fields: Record<string, string[]> = {};
  nodes.forEach((n) => {
    const b = bNodes.get(n.id);
    if (!b) {
      status[n.id] = "new";
    } else {
      const ch = changedNodeFields(b, n);
      status[n.id] = ch.length ? "modified" : "implemented";
      if (ch.length) fields[n.id] = ch;
    }
  });
  const deletedNodes = baseline.nodes.filter((n) => !cNodes.has(n.id));
  const key = (e: WFEdge) => `${e.from}→${e.to}`;
  const bEdges = new Map(baseline.edges.map((e) => [key(e), e]));
  const cEdges = new Map(edges.map((e) => [key(e), e]));
  const edgesAdded = edges.filter((e) => !bEdges.has(key(e)));
  const edgesRemoved = baseline.edges.filter((e) => !cEdges.has(key(e)));
  const edgesRelabeled = edges
    .filter((e) => bEdges.has(key(e)) && (bEdges.get(key(e))!.label || "") !== (e.label || ""))
    .map((e) => ({ edge: e, was: bEdges.get(key(e))!.label || "" }));
  const pendingCount =
    Object.values(status).filter((s) => s !== "implemented").length +
    deletedNodes.length + edgesAdded.length + edgesRemoved.length + edgesRelabeled.length;
  return { status, fields, deletedNodes, edgesAdded, edgesRemoved, edgesRelabeled, pendingCount };
}
