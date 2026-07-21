import { describe, expect, test } from "bun:test";
import { computeDiff, type Workflow, type WFNode } from "./diff";

const node = (id: string, over: Partial<WFNode> = {}): WFNode => ({
  id, type: "skill", title: `Node ${id}`, x: 100, y: 100,
  files: ["CLAUDE.md"], config: { skillName: "x", instructions: "do x" }, ...over,
});

const wf = (nodes: WFNode[], edges = [] as Workflow["edges"]): Workflow => ({
  format: "workflow-canvas/v2", name: "t", description: "", nodes, edges,
});

describe("computeDiff", () => {
  test("identical → everything implemented, zero pending", () => {
    const b = wf([node("a"), node("b")]);
    const d = computeDiff(b, b.nodes, b.edges);
    expect(d.pendingCount).toBe(0);
    expect(d.status.a).toBe("implemented");
  });

  test("position move is NOT pending (layout ≠ intent)", () => {
    const b = wf([node("a")]);
    const moved = [node("a", { x: 900, y: 700 })];
    const d = computeDiff(b, moved, []);
    expect(d.status.a).toBe("implemented");
    expect(d.pendingCount).toBe(0);
  });

  test("persisted status field itself is ignored by the diff", () => {
    const b = wf([node("a", { status: "implemented" })]);
    const cur = [node("a", { status: "modified" })];
    expect(computeDiff(b, cur, []).pendingCount).toBe(0);
  });

  test("config edit → modified with named field", () => {
    const b = wf([node("a")]);
    const cur = [node("a", { config: { skillName: "x", instructions: "do y" } })];
    const d = computeDiff(b, cur, []);
    expect(d.status.a).toBe("modified");
    expect(d.fields.a).toEqual(["config.instructions"]);
  });

  test("title edit → modified (id stays, no delete+new)", () => {
    const b = wf([node("a")]);
    const d = computeDiff(b, [node("a", { title: "Renamed" })], []);
    expect(d.status.a).toBe("modified");
    expect(d.fields.a).toEqual(["title"]);
    expect(d.deletedNodes).toHaveLength(0);
  });

  test("new node, deleted node, edge add/remove/relabel all counted", () => {
    const b = wf([node("a"), node("b")], [
      { id: "e1", from: "a", to: "b", label: "" },
      { id: "e2", from: "b", to: "a", label: "old" },
    ]);
    const cur = [node("a"), node("c")];
    const edges = [{ id: "e3", from: "a", to: "c", label: "go" }];
    const d = computeDiff(b, cur, edges);
    expect(d.status.c).toBe("new");
    expect(d.deletedNodes.map((n) => n.id)).toEqual(["b"]);
    expect(d.edgesAdded).toHaveLength(1);
    expect(d.edgesRemoved).toHaveLength(2);
    expect(d.pendingCount).toBe(5);
  });

  test("edge relabel detected with previous label", () => {
    const b = wf([node("a"), node("b")], [{ id: "e1", from: "a", to: "b", label: "yes" }]);
    const d = computeDiff(b, b.nodes, [{ id: "e1", from: "a", to: "b", label: "no" }]);
    expect(d.edgesRelabeled[0].was).toBe("yes");
    expect(d.pendingCount).toBe(1);
  });

  test("no baseline → change tracking inactive", () => {
    const d = computeDiff(null, [node("a")], []);
    expect(d.pendingCount).toBe(0);
    expect(d.status.a).toBeUndefined();
  });

  test("files whitespace-only entries ignored in comparison", () => {
    const b = wf([node("a", { files: ["CLAUDE.md"] })]);
    const cur = [node("a", { files: ["CLAUDE.md", "", "  "] })];
    expect(computeDiff(b, cur, []).pendingCount).toBe(0);
  });
});
