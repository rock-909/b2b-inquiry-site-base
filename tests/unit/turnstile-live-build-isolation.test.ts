/* eslint-disable security/detect-non-literal-fs-filename -- 仅读写本测试通过 mkdtempSync 创建的一次性临时夹具目录 */
import { spawnSync } from "node:child_process";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  prepareTurnstileLiveBuild,
  resolveInstalledNextCli,
  SHARED_LIVE_DIST_DIR,
  writeIsolatedBuildFile,
} from "../e2e/helpers/turnstile-live-build";

const REPO_ROOT = resolve(__dirname, "../..");
const createdDirs: string[] = [];

function hasPathEntry(filePath: string): boolean {
  try {
    lstatSync(filePath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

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

  // 复制 tsconfig.json 与 next-env.d.ts 时必须写入独立私有字节，绝不保留指向原文件的可写软链；
  // 若源文件为失效软链导致复制失败，必须在调用 runBuild 前报错中止并清理临时目录。
  it("copies tsconfig.json and next-env.d.ts as private bytes instead of symlinks and aborts before runBuild on broken symlinks", async () => {
    const externalDir = mkdtempSync(join(tmpdir(), "b2b-turnstile-targets-"));
    const fixtureRoot = mkdtempSync(join(tmpdir(), "b2b-turnstile-symlinks-"));
    createdDirs.push(externalDir, fixtureRoot);

    const externalTsconfig = join(externalDir, "tsconfig.target.json");
    const externalNextEnv = join(externalDir, "next-env.target.d.ts");
    const originalTsconfigContent = '{"compilerOptions": {"strict": true}}\n';
    const originalNextEnvContent = 'import "./.next/types/routes.d.ts";\n';
    writeFileSync(externalTsconfig, originalTsconfigContent, "utf8");
    writeFileSync(externalNextEnv, originalNextEnvContent, "utf8");

    symlinkSync(externalTsconfig, join(fixtureRoot, "tsconfig.json"));
    symlinkSync(externalNextEnv, join(fixtureRoot, "next-env.d.ts"));

    const handle = await prepareTurnstileLiveBuild({
      repoRoot: fixtureRoot,
      runBuild: ({ buildRoot }) => {
        const copiedTsconfigPath = join(buildRoot, "tsconfig.json");
        const copiedNextEnvPath = join(buildRoot, "next-env.d.ts");

        expect(lstatSync(copiedTsconfigPath).isSymbolicLink()).toBe(false);
        expect(lstatSync(copiedTsconfigPath).isFile()).toBe(true);
        expect(lstatSync(copiedNextEnvPath).isSymbolicLink()).toBe(false);
        expect(lstatSync(copiedNextEnvPath).isFile()).toBe(true);

        // 在隔离构建根内改写配置不得影响原软链目标文件。
        writeFileSync(copiedTsconfigPath, '{"mutated": true}\n', "utf8");
        writeFileSync(copiedNextEnvPath, "// mutated in temp root\n", "utf8");
      },
    });

    expect(readFileSync(externalTsconfig, "utf8")).toBe(
      originalTsconfigContent,
    );
    expect(readFileSync(externalNextEnv, "utf8")).toBe(originalNextEnvContent);
    handle.cleanup();

    // 失效软链必须在 runBuild 执行前报错中止。
    const brokenFixtureRoot = mkdtempSync(
      join(tmpdir(), "b2b-turnstile-broken-symlink-"),
    );
    createdDirs.push(brokenFixtureRoot);
    symlinkSync(
      join(externalDir, "does-not-exist.json"),
      join(brokenFixtureRoot, "tsconfig.json"),
    );

    let runBuildCalled = false;
    await expect(
      prepareTurnstileLiveBuild({
        repoRoot: brokenFixtureRoot,
        runBuild: () => {
          runBuildCalled = true;
        },
      }),
    ).rejects.toThrow(/ENOENT/u);
    expect(runBuildCalled).toBe(false);
  });

  // 可选 next-env.d.ts 显式存在时，必须以独立常规文件字节复制进隔离构建根且不带入 .git 条目。
  it("copies optional next-env.d.ts as a private regular file when explicitly present in the fixture root", async () => {
    const fixtureRoot = mkdtempSync(
      join(tmpdir(), "b2b-turnstile-next-env-present-"),
    );
    createdDirs.push(fixtureRoot);
    const originalNextEnv = 'import "./.next/types/routes.d.ts";\n';
    const originalTsconfig = '{"include": ["next-env.d.ts"]}\n';
    mkdirSync(join(fixtureRoot, ".git"), { recursive: true });
    writeFileSync(join(fixtureRoot, "tsconfig.json"), originalTsconfig, "utf8");
    writeFileSync(join(fixtureRoot, "next-env.d.ts"), originalNextEnv, "utf8");

    const handle = await prepareTurnstileLiveBuild({
      repoRoot: fixtureRoot,
      runBuild: ({ buildRoot }) => {
        const copiedNextEnvPath = join(buildRoot, "next-env.d.ts");
        const copiedNextEnvStat = lstatSync(copiedNextEnvPath);
        expect(copiedNextEnvStat.isSymbolicLink()).toBe(false);
        expect(copiedNextEnvStat.isFile()).toBe(true);
        expect(readFileSync(copiedNextEnvPath, "utf8")).toBe(originalNextEnv);
        expect(hasPathEntry(join(buildRoot, ".git"))).toBe(false);

        writeFileSync(copiedNextEnvPath, "// mutated in isolated root\n");
      },
    });

    expect(readFileSync(join(fixtureRoot, "next-env.d.ts"), "utf8")).toBe(
      originalNextEnv,
    );
    handle.cleanup();
    expect(hasPathEntry(handle.buildRoot)).toBe(false);
  });

  // 洁净检出夹具中显式缺失可选 next-env.d.ts 时，隔离构建根仍可正常准备且不创建该文件，
  // 修改隔离副本不污染源夹具，排除 .git 条目，并在 cleanup 后彻底清理隔离目录。
  it("prepares an isolated build root when optional next-env.d.ts is absent in a clean checkout fixture", async () => {
    const fixtureRoot = mkdtempSync(
      join(tmpdir(), "b2b-turnstile-next-env-absent-"),
    );
    let handle:
      Awaited<ReturnType<typeof prepareTurnstileLiveBuild>> | undefined;
    try {
      const originalPackageJson = '{"name": "turnstile-clean-fixture"}\n';
      const originalTsconfig = '{"include": ["src/**/*.ts"]}\n';
      mkdirSync(join(fixtureRoot, ".git"), { recursive: true });
      writeFileSync(
        join(fixtureRoot, "package.json"),
        originalPackageJson,
        "utf8",
      );
      writeFileSync(
        join(fixtureRoot, "tsconfig.json"),
        originalTsconfig,
        "utf8",
      );
      expect(() =>
        readFileSync(join(fixtureRoot, "next-env.d.ts"), "utf8"),
      ).toThrow(/ENOENT/u);

      const preparedHandle = await prepareTurnstileLiveBuild({
        repoRoot: fixtureRoot,
        runBuild: ({ buildRoot }) => {
          const copiedPackageJsonPath = join(buildRoot, "package.json");
          const copiedPackageJsonStat = lstatSync(copiedPackageJsonPath);
          expect(copiedPackageJsonStat.isSymbolicLink()).toBe(false);
          expect(copiedPackageJsonStat.isFile()).toBe(true);
          expect(readFileSync(copiedPackageJsonPath, "utf8")).toBe(
            originalPackageJson,
          );

          const copiedTsconfigPath = join(buildRoot, "tsconfig.json");
          const copiedTsconfigStat = lstatSync(copiedTsconfigPath);
          expect(copiedTsconfigStat.isSymbolicLink()).toBe(false);
          expect(copiedTsconfigStat.isFile()).toBe(true);
          expect(readFileSync(copiedTsconfigPath, "utf8")).toBe(
            originalTsconfig,
          );

          // 修改隔离构建根内的 tsconfig.json 副本不得污染源夹具。
          writeFileSync(
            copiedTsconfigPath,
            '{"mutatedInIsolatedRoot": true}\n',
            "utf8",
          );

          expect(() =>
            readFileSync(join(buildRoot, "next-env.d.ts"), "utf8"),
          ).toThrow(/ENOENT/u);
          expect(hasPathEntry(join(buildRoot, ".git"))).toBe(false);
        },
      });
      handle = preparedHandle;

      expect(readFileSync(join(fixtureRoot, "tsconfig.json"), "utf8")).toBe(
        originalTsconfig,
      );
      preparedHandle.cleanup();
      expect(() =>
        readFileSync(join(preparedHandle.buildRoot, "tsconfig.json"), "utf8"),
      ).toThrow(/ENOENT/u);
      expect(hasPathEntry(preparedHandle.buildRoot)).toBe(false);
    } finally {
      handle?.cleanup();
      rmSync(fixtureRoot, { recursive: true, force: true });
    }
  });

  // 在真实仓库根准备隔离构建根时：以私有常规文件复制冻结锁文件与配置、排除 .git 目录项本身，
  // 仅通过 process.execPath 直调已解析的 Next CLI（不启动任何 pnpm 子进程），
  // 并在离线/阻断代理环境下校验版本输出及 pnpm-lock.yaml 内容保持不变。
  it("resolves and runs the installed Next CLI directly in the isolated repo root while excluding .git and preserving pnpm-lock.yaml", async () => {
    const initialLockfile = readFileSync(
      join(REPO_ROOT, "pnpm-lock.yaml"),
      "utf8",
    );
    const initialWorkspace = readFileSync(
      join(REPO_ROOT, "pnpm-workspace.yaml"),
      "utf8",
    );
    const offlineEnv: NodeJS.ProcessEnv = {
      ...process.env,
      npm_config_offline: "true",
      npm_config_prefer_offline: "true",
      npm_config_registry: "http://127.0.0.1:1",
      HTTP_PROXY: "http://127.0.0.1:1",
      HTTPS_PROXY: "http://127.0.0.1:1",
      NO_PROXY: "",
      COREPACK_ENABLE_NETWORK: "0",
    };

    const handle = await prepareTurnstileLiveBuild({
      repoRoot: REPO_ROOT,
      runBuild: ({ buildRoot }) => {
        const isolatedLockfileStat = lstatSync(
          join(buildRoot, "pnpm-lock.yaml"),
        );
        expect(isolatedLockfileStat.isSymbolicLink()).toBe(false);
        expect(isolatedLockfileStat.isFile()).toBe(true);
        expect(readFileSync(join(buildRoot, "pnpm-lock.yaml"), "utf8")).toBe(
          initialLockfile,
        );
        expect(
          readFileSync(join(buildRoot, "pnpm-workspace.yaml"), "utf8"),
        ).toBe(initialWorkspace);
        expect(hasPathEntry(join(buildRoot, ".git"))).toBe(false);
        const isolatedTsconfigStat = lstatSync(
          join(buildRoot, "tsconfig.json"),
        );
        expect(isolatedTsconfigStat.isSymbolicLink()).toBe(false);
        expect(isolatedTsconfigStat.isFile()).toBe(true);
        // next-env.d.ts 位于 .gitignore，洁净检出中可能不存在；按源目录实际存在状态校验隔离根结果。
        if (hasPathEntry(join(REPO_ROOT, "next-env.d.ts"))) {
          const isolatedNextEnvStat = lstatSync(
            join(buildRoot, "next-env.d.ts"),
          );
          expect(isolatedNextEnvStat.isSymbolicLink()).toBe(false);
          expect(isolatedNextEnvStat.isFile()).toBe(true);
        } else {
          expect(hasPathEntry(join(buildRoot, "next-env.d.ts"))).toBe(false);
        }

        const nextCli = resolveInstalledNextCli(buildRoot);
        const directCheck = spawnSync(
          process.execPath,
          [nextCli, "--version"],
          {
            cwd: buildRoot,
            env: offlineEnv,
            encoding: "utf8",
            timeout: 15_000,
          },
        );
        expect(directCheck.error).toBeUndefined();
        expect(directCheck.status).toBe(0);
        expect(directCheck.stdout).toMatch(/Next\.js v\d+/u);
      },
    });

    const isolatedLockfilePath = join(handle.buildRoot, "pnpm-lock.yaml");
    expect(readFileSync(isolatedLockfilePath, "utf8")).toBe(initialLockfile);
    expect(readFileSync(join(REPO_ROOT, "pnpm-lock.yaml"), "utf8")).toBe(
      initialLockfile,
    );

    handle.cleanup();
    expect(hasPathEntry(handle.buildRoot)).toBe(false);
    expect(readFileSync(join(REPO_ROOT, "pnpm-lock.yaml"), "utf8")).toBe(
      initialLockfile,
    );
  });

  // 共享配置/词典通过软链（文件软链与目录软链）挂载在 src/ 与 messages/ 下时，
  // 隔离构建根必须将其物化为私有常规文件；通过 writeIsolatedBuildFile 改写后原共享文件字节不变，
  // 且 writeIsolatedBuildFile 拒绝越界路径、软链父目录和软链目标文件。
  it("dereferences symlinked src/messages files and directories and refuses unsafe writes outside the isolated root", async () => {
    const sharedDir = mkdtempSync(join(tmpdir(), "b2b-shared-config-"));
    const fixtureRoot = mkdtempSync(join(tmpdir(), "b2b-symlinked-dirs-"));
    createdDirs.push(sharedDir, fixtureRoot);

    const sharedSiteConfig = join(sharedDir, "shared-single-site.ts");
    const sharedMessagesDir = join(sharedDir, "shared-messages-base");
    const sharedEnMessages = join(sharedMessagesDir, "en", "messages.json");
    const originalSiteConfigBytes = Buffer.from(
      'export const SINGLE_SITE_CONFIG = { name: "Shared Brand" };\n',
      "utf8",
    );
    const originalMessagesBytes = Buffer.from(
      '{"navigation":{"home":"Home"}}\n',
      "utf8",
    );

    mkdirSync(dirname(sharedEnMessages), { recursive: true });
    writeFileSync(sharedSiteConfig, originalSiteConfigBytes);
    writeFileSync(sharedEnMessages, originalMessagesBytes);

    mkdirSync(join(fixtureRoot, "src", "config"), { recursive: true });
    mkdirSync(join(fixtureRoot, "messages"), { recursive: true });
    symlinkSync(
      sharedSiteConfig,
      join(fixtureRoot, "src", "config", "single-site.ts"),
    );
    symlinkSync(sharedMessagesDir, join(fixtureRoot, "messages", "base"));

    const handle = await prepareTurnstileLiveBuild({
      repoRoot: fixtureRoot,
      runBuild: ({ buildRoot }) => {
        const isolatedConfig = join(
          buildRoot,
          "src",
          "config",
          "single-site.ts",
        );
        const isolatedMessagesBase = join(buildRoot, "messages", "base");
        const isolatedEnMessages = join(
          buildRoot,
          "messages",
          "base",
          "en",
          "messages.json",
        );

        expect(lstatSync(isolatedConfig).isSymbolicLink()).toBe(false);
        expect(lstatSync(isolatedConfig).isFile()).toBe(true);
        expect(lstatSync(isolatedMessagesBase).isSymbolicLink()).toBe(false);
        expect(lstatSync(isolatedMessagesBase).isDirectory()).toBe(true);
        expect(lstatSync(isolatedEnMessages).isSymbolicLink()).toBe(false);
        expect(lstatSync(isolatedEnMessages).isFile()).toBe(true);

        writeIsolatedBuildFile(
          buildRoot,
          join("src", "config", "single-site.ts"),
          'export const SINGLE_SITE_CONFIG = { name: "Mutated In Isolated Root" };\n',
        );
        writeIsolatedBuildFile(
          buildRoot,
          join("messages", "base", "en", "messages.json"),
          '{"navigation":{"home":"Mutated"}}\n',
        );

        // 验证 writeIsolatedBuildFile 拒绝越界路径、软链父目录与软链目标。
        expect(() =>
          writeIsolatedBuildFile(buildRoot, "../escape.txt", "bad"),
        ).toThrow(/outside buildRoot/u);

        symlinkSync(sharedDir, join(buildRoot, "linked-parent"));
        expect(() =>
          writeIsolatedBuildFile(
            buildRoot,
            join("linked-parent", "shared-single-site.ts"),
            "bad",
          ),
        ).toThrow(/non-private parent directory/u);

        symlinkSync(sharedSiteConfig, join(buildRoot, "linked-file.ts"));
        expect(() =>
          writeIsolatedBuildFile(buildRoot, "linked-file.ts", "bad"),
        ).toThrow(/symlink or non-regular target/u);
      },
    });

    // 原共享文件字节必须完全不变。
    expect(readFileSync(sharedSiteConfig).equals(originalSiteConfigBytes)).toBe(
      true,
    );
    expect(readFileSync(sharedEnMessages).equals(originalMessagesBytes)).toBe(
      true,
    );

    handle.cleanup();
    expect(hasPathEntry(handle.buildRoot)).toBe(false);
  });
});
