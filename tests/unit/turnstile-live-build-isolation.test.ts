/* eslint-disable security/detect-non-literal-fs-filename -- 仅读写本测试通过 mkdtempSync 创建的一次性临时夹具目录 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  prepareTurnstileLiveBuild,
  SHARED_LIVE_DIST_DIR,
} from "../e2e/helpers/turnstile-live-build";

const createdDirs: string[] = [];

function createDisposableFixture(): string {
  const dir = mkdtempSync(join(tmpdir(), "b2b-turnstile-isolation-fixture-"));
  createdDirs.push(dir);
  const sharedDist = join(dir, SHARED_LIVE_DIST_DIR);
  mkdirSync(sharedDist, { recursive: true });
  writeFileSync(join(sharedDist, "existing-artifact.txt"), "keep-me", "utf8");
  writeFileSync(
    join(dir, "next-env.d.ts"),
    'import "./.next/types/routes.d.ts";\n',
    "utf8",
  );
  writeFileSync(
    join(dir, "tsconfig.json"),
    '{\n  "include": ["next-env.d.ts", ".next/types/**/*.ts"]\n}\n',
    "utf8",
  );
  return dir;
}

describe("turnstile live build concurrency isolation", () => {
  afterEach(() => {
    while (createdDirs.length > 0) {
      const dir = createdDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  // 仅在一次性临时夹具中复现并发交错：不破坏共享 .next-e2e-turnstile 与其他构建产物，
  // 且不向仓库根目录 next-env.d.ts 回写过期内容。
  it("isolates interleaved concurrent runs without deleting shared distDir or writing stale next-env.d.ts", async () => {
    const fixtureRoot = createDisposableFixture();
    const sharedArtifactPath = join(
      fixtureRoot,
      SHARED_LIVE_DIST_DIR,
      "existing-artifact.txt",
    );
    const nextEnvPath = join(fixtureRoot, "next-env.d.ts");
    const tsconfigPath = join(fixtureRoot, "tsconfig.json");
    const initialNextEnv = readFileSync(nextEnvPath, "utf8");
    const initialTsconfig = readFileSync(tsconfigPath, "utf8");

    let activeBuilds = 0;
    let maxConcurrentBuilds = 0;

    const makeSimulatedBuild = (label: string) => async (distDir: string) => {
      activeBuilds += 1;
      maxConcurrentBuilds = Math.max(maxConcurrentBuilds, activeBuilds);
      try {
        // 模拟 next build 向私有 distDir 写入产物，并临时改写根部 next-env.d.ts 与 tsconfig.json。
        mkdirSync(join(fixtureRoot, distDir), { recursive: true });
        writeFileSync(
          join(fixtureRoot, distDir, "BUILD_ID"),
          `build-${label}`,
          "utf8",
        );
        writeFileSync(
          nextEnvPath,
          `import "./${distDir}/types/routes.d.ts";\n`,
          "utf8",
        );
        writeFileSync(
          tsconfigPath,
          `{\n  "include": ["next-env.d.ts", "${distDir}/types/**/*.ts"]\n}\n`,
          "utf8",
        );
        await new Promise((resolve) => setTimeout(resolve, 60));
      } finally {
        activeBuilds -= 1;
      }
    };

    const [runA, runB] = await Promise.all([
      prepareTurnstileLiveBuild({
        repoRoot: fixtureRoot,
        runBuild: makeSimulatedBuild("A"),
      }),
      prepareTurnstileLiveBuild({
        repoRoot: fixtureRoot,
        runBuild: makeSimulatedBuild("B"),
      }),
    ]);

    // 两次子构建在临界区内严格互斥，且各自拥有独立私有输出目录。
    expect(maxConcurrentBuilds).toBe(1);
    expect(runA.distDir).not.toBe(SHARED_LIVE_DIST_DIR);
    expect(runB.distDir).not.toBe(SHARED_LIVE_DIST_DIR);
    expect(runA.distDir).not.toBe(runB.distDir);

    // 预置的共享工作产物与两次运行各自的构建产物均保持完好。
    const runABuildIdPath = join(runA.absoluteDistDir, "BUILD_ID");
    const runBBuildIdPath = join(runB.absoluteDistDir, "BUILD_ID");
    expect(readFileSync(sharedArtifactPath, "utf8")).toBe("keep-me");
    expect(readFileSync(runABuildIdPath, "utf8")).toBe("build-A");
    expect(readFileSync(runBBuildIdPath, "utf8")).toBe("build-B");
    expect(readFileSync(nextEnvPath, "utf8")).toBe(initialNextEnv);
    expect(readFileSync(tsconfigPath, "utf8")).toBe(initialTsconfig);

    // 模拟外部进程在测试运行期间更新了 next-env.d.ts；后续 cleanup 绝不能回写陈旧快照。
    const externalUpdatedNextEnv =
      'import "./.next-external/types/routes.d.ts";\n';
    writeFileSync(nextEnvPath, externalUpdatedNextEnv, "utf8");

    runA.cleanup();
    expect(() => readFileSync(runABuildIdPath, "utf8")).toThrow(/ENOENT/u);
    expect(readFileSync(runBBuildIdPath, "utf8")).toBe("build-B");
    expect(readFileSync(sharedArtifactPath, "utf8")).toBe("keep-me");
    expect(readFileSync(nextEnvPath, "utf8")).toBe(externalUpdatedNextEnv);

    runB.cleanup();
    expect(() => readFileSync(runBBuildIdPath, "utf8")).toThrow(/ENOENT/u);
    expect(readFileSync(sharedArtifactPath, "utf8")).toBe("keep-me");
    expect(readFileSync(nextEnvPath, "utf8")).toBe(externalUpdatedNextEnv);
    expect(readFileSync(tsconfigPath, "utf8")).toBe(initialTsconfig);
  });
});
