import { resolve, sep } from "node:path";
import { realpathSync, statSync } from "node:fs";

type RootEnv = {
  WF_ROOT?: string | undefined;
};

export function pickRootOverride(argv: string[], env: RootEnv): string | null {
  let override: string | null = null;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--root") {
      const next = argv[i + 1];
      if (next == null || next.startsWith("--")) {
        throw new Error("Missing value for --root");
      }
      override = next;
      i += 1;
      continue;
    }
    if (arg.startsWith("--root=")) {
      override = arg.slice("--root=".length);
    }
  }

  return override ?? env.WF_ROOT ?? null;
}

export function resolveRootConfig(installDir: string, override: string | null): {
  root: string;
  stateDir: string;
} {
  if (override) {
    const root = resolve(override);
    return { root, stateDir: root };
  }

  return {
    root: resolve(installDir, ".."),
    stateDir: installDir,
  };
}

export function assertDirectory(path: string): void {
  try {
    const stat = statSync(path);
    if (!stat.isDirectory()) {
      throw new Error(`Root path is not a directory: ${path}`);
    }
  } catch (error) {
    if (error instanceof Error && error.message === `Root path is not a directory: ${path}`) {
      throw error;
    }
    const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
    if (code === "ENOENT") {
      throw new Error(`Root directory does not exist: ${path}`);
    }
    if (code === "ENOTDIR") {
      throw new Error(`Root path is not a directory: ${path}`);
    }
    throw error;
  }
}

export function makeSafeResolve(root: string): (p: string) => string | null {
  const realRoot = realpathSync(root);

  return (p: string): string | null => {
    if (!p || p.startsWith("/") || p.startsWith("~") || /^[A-Za-z]:/.test(p)) return null;
    if (p.split(/[\\/]/).includes("..")) return null;
    const abs = resolve(root, p);
    if (abs !== root && !abs.startsWith(root + sep)) return null;
    try {
      const real = realpathSync(abs);
      if (real !== realRoot && !real.startsWith(realRoot + sep)) return null;
    } catch {
      // Path doesn't exist (yet) — lexical checks already passed; existence
      // checks downstream will report false. Nothing to follow, nothing to leak.
    }
    return abs;
  };
}
