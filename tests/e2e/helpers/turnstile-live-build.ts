/* eslint-disable security/detect-non-literal-fs-filename -- 仅读写由受控仓库根目录或 OS 临时目录派生的构建锁与隔离目录 */
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, resolve } from "node:path";

export const SHARED_LIVE_DIST_DIR = ".next-e2e-turnstile";

const DEFAULT_LOCK_TIMEOUT_MS = 180_000;
const LOCK_POLL_INTERVAL_MS = 50;
const LOCK_OWNER_FILE = "owner.json";
const GUARDED_ROOT_FILES = ["next-env.d.ts", "tsconfig.json"] as const;

export interface TurnstileLiveBuildHandle {
  readonly distDir: string;
  readonly absoluteDistDir: string;
  cleanup: () => void;
}

export interface PrepareTurnstileLiveBuildOptions {
  readonly repoRoot: string;
  readonly runBuild: (distDir: string) => void | Promise<void>;
  readonly lockTimeoutMs?: number;
}

interface LockOwnerInfo {
  readonly pid: number;
  readonly createdAt: number;
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function tryClearStaleLock(lockDir: string): boolean {
  const ownerPath = join(lockDir, LOCK_OWNER_FILE);
  if (!existsSync(ownerPath)) return false;
  try {
    const raw = JSON.parse(
      readFileSync(ownerPath, "utf8"),
    ) as Partial<LockOwnerInfo>;
    if (typeof raw.pid === "number" && !isProcessAlive(raw.pid)) {
      rmSync(lockDir, { recursive: true, force: true });
      return true;
    }
  } catch {
    // 锁文件可能正在写入中，等待下一轮轮询。
  }
  return false;
}

async function acquireBuildLock(
  lockDir: string,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    try {
      mkdirSync(lockDir);
      writeFileSync(
        join(lockDir, LOCK_OWNER_FILE),
        JSON.stringify({ pid: process.pid, createdAt: Date.now() }),
        "utf8",
      );
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw error;
      }
      if (tryClearStaleLock(lockDir)) {
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error(
          `Timed out waiting for Turnstile live build lock: ${lockDir}`,
          { cause: error },
        );
      }
      await new Promise((resolveWait) =>
        setTimeout(resolveWait, LOCK_POLL_INTERVAL_MS),
      );
    }
  }
}

function readOptionalFile(filePath: string): string | null {
  return existsSync(filePath) ? readFileSync(filePath, "utf8") : null;
}

function restoreOptionalFile(filePath: string, snapshot: string | null): void {
  const current = readOptionalFile(filePath);
  if (current === snapshot) return;
  if (snapshot === null) {
    rmSync(filePath, { force: true });
    return;
  }
  writeFileSync(filePath, snapshot, "utf8");
}

// 为每次 live-mode Turnstile 构建分配独立子目录，并用 OS 临时目录原子锁保护
// next build 临界区内的 next-env.d.ts / tsconfig.json 恢复；绝不删除共享目录，
// 也不在 afterAll 回写陈旧的 next-env.d.ts。
export async function prepareTurnstileLiveBuild({
  repoRoot,
  runBuild,
  lockTimeoutMs = DEFAULT_LOCK_TIMEOUT_MS,
}: PrepareTurnstileLiveBuildOptions): Promise<TurnstileLiveBuildHandle> {
  const resolvedRoot = resolve(repoRoot);
  const repoHash = createHash("sha256")
    .update(resolvedRoot)
    .digest("hex")
    .slice(0, 16);
  const lockDir = join(tmpdir(), `b2b-turnstile-build-lock-${repoHash}`);
  const runId = `run-${process.pid}-${randomUUID()}`;
  const distDir = posix.join(SHARED_LIVE_DIST_DIR, runId);
  const absoluteDistDir = join(resolvedRoot, SHARED_LIVE_DIST_DIR, runId);

  await acquireBuildLock(lockDir, lockTimeoutMs);
  const snapshots = GUARDED_ROOT_FILES.map((name) => {
    const filePath = join(resolvedRoot, name);
    return [filePath, readOptionalFile(filePath)] as const;
  });

  try {
    mkdirSync(absoluteDistDir, { recursive: true });
    await runBuild(distDir);
  } catch (error) {
    rmSync(absoluteDistDir, { recursive: true, force: true });
    throw error;
  } finally {
    for (const [filePath, snapshot] of snapshots) {
      restoreOptionalFile(filePath, snapshot);
    }
    rmSync(lockDir, { recursive: true, force: true });
  }

  return {
    distDir,
    absoluteDistDir,
    cleanup() {
      rmSync(absoluteDistDir, { recursive: true, force: true });
    },
  };
}
