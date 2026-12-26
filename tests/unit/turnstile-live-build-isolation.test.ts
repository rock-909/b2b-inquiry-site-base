/* eslint-disable security/detect-non-literal-fs-filename -- 仅读写本测试通过 mkdtempSync 创建的一次性临时夹具目录 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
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
  writeFileSync(join(dir, ".env.local"), "SECRET_TOKEN=do-not-copy\n", "utf8");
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

  // 并发 A/B 运行在各自的 OS 临时隔离构建根内执行：不触碰共享根配置与 .next-e2e-turnstile，
  // 不复制敏感 .env* 文件，且各自读取到独立的 BUILD_ID。
  it("isolates concurrent A/B runs in independent temp build roots with distinct BUILD_IDs", async () => {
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

    const makeSimulatedBuild =
      (label: string) =>
      async ({
        buildRoot,
        distDir,
        absoluteDistDir,
      }: {
        buildRoot: string;
        distDir: string;
        absoluteDistDir: string;
      }) => {
        // 模拟 next build 在隔离构建根内写入产物并改写该构建根内的配置文件。
        mkdirSync(absoluteDistDir, { recursive: true });
        writeFileSync(
          join(absoluteDistDir, "BUILD_ID"),
          `build-${label}`,
          "utf8",
        );
        writeFileSync(
          join(buildRoot, "next-env.d.ts"),
          `import "./${distDir}/types/routes.d.ts";\n`,
          "utf8",
        );
        writeFileSync(
          join(buildRoot, "tsconfig.json"),
          `{\n  "include": ["next-env.d.ts", "${distDir}/types/**/*.ts"]\n}\n`,
          "utf8",
        );
        await new Promise((resolveWait) => setTimeout(resolveWait, 40));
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

    expect(dirname(runA.buildRoot)).toBe(resolve(tmpdir()));
    expect(dirname(runB.buildRoot)).toBe(resolve(tmpdir()));
    expect(runA.buildRoot).not.toBe(fixtureRoot);
    expect(runB.buildRoot).not.toBe(fixtureRoot);
    expect(runA.buildRoot).not.toBe(runB.buildRoot);

    // 不得把仓库中的 .env.local 敏感文件复制到临时构建根。
    expect(() =>
      readFileSync(join(runA.buildRoot, ".env.local"), "utf8"),
    ).toThrow(/ENOENT/u);

    // 预置的共享工作产物、根配置文件与两次运行各自的 BUILD_ID 均保持完好。
    const runABuildIdPath = join(runA.absoluteDistDir, "BUILD_ID");
    const runBBuildIdPath = join(runB.absoluteDistDir, "BUILD_ID");
    expect(readFileSync(sharedArtifactPath, "utf8")).toBe("keep-me");
    expect(readFileSync(runABuildIdPath, "utf8")).toBe("build-A");
    expect(readFileSync(runBBuildIdPath, "utf8")).toBe("build-B");
    expect(readFileSync(nextEnvPath, "utf8")).toBe(initialNextEnv);
    expect(readFileSync(tsconfigPath, "utf8")).toBe(initialTsconfig);

    runA.cleanup();
    expect(() => readFileSync(runABuildIdPath, "utf8")).toThrow(/ENOENT/u);
    expect(readFileSync(runBBuildIdPath, "utf8")).toBe("build-B");
    expect(readFileSync(sharedArtifactPath, "utf8")).toBe("keep-me");

    runB.cleanup();
    expect(() => readFileSync(runBBuildIdPath, "utf8")).toThrow(/ENOENT/u);
    expect(readFileSync(sharedArtifactPath, "utf8")).toBe("keep-me");
    expect(readFileSync(nextEnvPath, "utf8")).toBe(initialNextEnv);
    expect(readFileSync(tsconfigPath, "utf8")).toBe(initialTsconfig);
  });

  // 编辑器在构建回调返回前保存根部 tsconfig.json / next-env.d.ts：成功路径与异常路径均必须完整保留，
  // 且异常路径自动清理自身临时构建根而不触碰共享目录。
  it("preserves editor saves to root tsconfig.json and next-env.d.ts made before runBuild returns on both success and error paths", async () => {
    const fixtureRoot = createDisposableFixture();
    const sharedArtifactPath = join(
      fixtureRoot,
      SHARED_LIVE_DIST_DIR,
      "existing-artifact.txt",
    );
    const nextEnvPath = join(fixtureRoot, "next-env.d.ts");
    const tsconfigPath = join(fixtureRoot, "tsconfig.json");
    const editorSavedNextEnv = 'import "./.next-editor/types/routes.d.ts";\n';
    const editorSavedTsconfig =
      '{\n  "compilerOptions": { "strict": true },\n  "include": ["next-env.d.ts", "src/**/*.ts"]\n}\n';

    const successHandle = await prepareTurnstileLiveBuild({
      repoRoot: fixtureRoot,
      runBuild: async ({ buildRoot, absoluteDistDir }) => {
        mkdirSync(absoluteDistDir, { recursive: true });
        writeFileSync(join(absoluteDistDir, "BUILD_ID"), "ok-success", "utf8");
        writeFileSync(
          join(buildRoot, "tsconfig.json"),
          '{"mutatedInIsolatedRoot": true}\n',
          "utf8",
        );
        // 模拟编辑器在构建返回前保存了共享仓库根目录的配置文件。
        writeFileSync(nextEnvPath, editorSavedNextEnv, "utf8");
        writeFileSync(tsconfigPath, editorSavedTsconfig, "utf8");
      },
    });

    expect(readFileSync(nextEnvPath, "utf8")).toBe(editorSavedNextEnv);
    expect(readFileSync(tsconfigPath, "utf8")).toBe(editorSavedTsconfig);
    expect(
      readFileSync(join(successHandle.absoluteDistDir, "BUILD_ID"), "utf8"),
    ).toBe("ok-success");
    successHandle.cleanup();
    expect(readFileSync(nextEnvPath, "utf8")).toBe(editorSavedNextEnv);
    expect(readFileSync(tsconfigPath, "utf8")).toBe(editorSavedTsconfig);

    const editorSavedNextEnvOnError =
      'import "./.next-editor-error/types/routes.d.ts";\n';
    const editorSavedTsconfigOnError =
      '{\n  "compilerOptions": { "noEmit": true },\n  "include": ["next-env.d.ts"]\n}\n';
    let failedBuildRoot = "";

    await expect(
      prepareTurnstileLiveBuild({
        repoRoot: fixtureRoot,
        runBuild: async ({ buildRoot, absoluteDistDir }) => {
          failedBuildRoot = buildRoot;
          mkdirSync(absoluteDistDir, { recursive: true });
          writeFileSync(join(absoluteDistDir, "BUILD_ID"), "failed", "utf8");
          writeFileSync(nextEnvPath, editorSavedNextEnvOnError, "utf8");
          writeFileSync(tsconfigPath, editorSavedTsconfigOnError, "utf8");
          throw new Error("simulated build failure");
        },
      }),
    ).rejects.toThrow("simulated build failure");

    expect(readFileSync(nextEnvPath, "utf8")).toBe(editorSavedNextEnvOnError);
    expect(readFileSync(tsconfigPath, "utf8")).toBe(editorSavedTsconfigOnError);
    expect(readFileSync(sharedArtifactPath, "utf8")).toBe("keep-me");
    expect(() =>
      readFileSync(join(failedBuildRoot, "tsconfig.json"), "utf8"),
    ).toThrow(/ENOENT/u);
  });
});
