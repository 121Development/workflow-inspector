import { afterEach, describe, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { assertDirectory, makeSafeResolve, pickRootOverride, resolveRootConfig } from "./paths";

const tempPaths: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "workflow-inspector-"));
  tempPaths.push(dir);
  return dir;
}

afterEach(() => {
  while (tempPaths.length > 0) {
    const path = tempPaths.pop();
    if (path) rmSync(path, { recursive: true, force: true });
  }
});

describe("pickRootOverride", () => {
  test("--root /x returns /x", () => {
    expect(pickRootOverride(["bun", "serve.ts", "--root", "/x"], {})).toBe("/x");
  });

  test("--root=/x returns /x", () => {
    expect(pickRootOverride(["bun", "serve.ts", "--root=/x"], {})).toBe("/x");
  });

  test("flag beats WF_ROOT", () => {
    expect(
      pickRootOverride(["bun", "serve.ts", "--root", "/flag"], { WF_ROOT: "/env" }),
    ).toBe("/flag");
  });

  test("falls back to WF_ROOT when no flag is present", () => {
    expect(pickRootOverride(["bun", "serve.ts"], { WF_ROOT: "/env" })).toBe("/env");
  });

  test("returns null when neither flag nor env is set", () => {
    expect(pickRootOverride(["bun", "serve.ts"], {})).toBeNull();
  });

  test("throws when --root is the last arg", () => {
    expect(() => pickRootOverride(["bun", "serve.ts", "--root"], {})).toThrow("Missing value for --root");
  });

  test("throws when --root is followed by another flag", () => {
    expect(() => pickRootOverride(["bun", "serve.ts", "--root", "--watch"], {})).toThrow("Missing value for --root");
  });
});

describe("resolveRootConfig", () => {
  test("preserves the default install-dir and parent-dir split when override is null", () => {
    const installDir = "/tmp/workflow-inspector";
    expect(resolveRootConfig(installDir, null)).toEqual({
      root: resolve(installDir, ".."),
      stateDir: installDir,
    });
  });

  test("anchors both root and state dir to an explicit override", () => {
    const installDir = "/tmp/workflow-inspector";
    const override = "./repo";
    expect(resolveRootConfig(installDir, override)).toEqual({
      root: resolve(override),
      stateDir: resolve(override),
    });
  });
});

describe("assertDirectory", () => {
  test("does not throw for a real directory", () => {
    const dir = makeTempDir();
    expect(() => assertDirectory(dir)).not.toThrow();
  });

  test("throws for a missing path", () => {
    const dir = makeTempDir();
    const missing = join(dir, "missing");
    expect(() => assertDirectory(missing)).toThrow(`Root directory does not exist: ${missing}`);
  });

  test("throws for a file path", () => {
    const dir = makeTempDir();
    const file = join(dir, "file.txt");
    writeFileSync(file, "x");
    expect(() => assertDirectory(file)).toThrow(`Root path is not a directory: ${file}`);
  });
});

describe("makeSafeResolve", () => {
  test("resolves a plain relative path under the root", () => {
    const root = makeTempDir();
    const safeResolve = makeSafeResolve(root);
    expect(safeResolve("subdir/file.txt")).toBe(join(root, "subdir", "file.txt"));
  });

  test("rejects ../ escapes", () => {
    const root = makeTempDir();
    const safeResolve = makeSafeResolve(root);
    expect(safeResolve("../escape")).toBeNull();
  });

  test("rejects leading absolute paths", () => {
    const root = makeTempDir();
    const safeResolve = makeSafeResolve(root);
    expect(safeResolve("/etc/passwd")).toBeNull();
  });

  test("rejects tilde-prefixed paths", () => {
    const root = makeTempDir();
    const safeResolve = makeSafeResolve(root);
    expect(safeResolve("~/secret")).toBeNull();
  });
});

describe("makeSafeResolve hardening", () => {
  test("existing target returns its realpath, not the lexical alias", () => {
    const root = mkdtempSync(join(tmpdir(), "wfroot-"));
    const dir = join(root, "sub");
    mkdirSync(dir);
    writeFileSync(join(dir, "real.txt"), "x");
    symlinkSync(join(dir, "real.txt"), join(root, "alias.txt"));
    const safe = makeSafeResolve(root);
    const out = safe("alias.txt");
    expect(out).toBe(realpathSync(join(dir, "real.txt")));
    rmSync(root, { recursive: true, force: true });
  });

  test("nonexistent leaf under a dir symlinked outside the root returns null", () => {
    const root = mkdtempSync(join(tmpdir(), "wfroot-"));
    const outside = mkdtempSync(join(tmpdir(), "wfout-"));
    symlinkSync(outside, join(root, "escape"));
    const safe = makeSafeResolve(root);
    expect(safe("escape/ghost.txt")).toBeNull();
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });
});
