/* eslint-disable security/detect-non-literal-fs-filename -- 仅从受控仓库根目录只读复制白名单构建输入到 OS 临时隔离构建目录 */
import {
  cpSync,
  existsSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, parse, resolve, sep } from "node:path";

export const SHARED_LIVE_DIST_DIR = ".next-e2e-turnstile";

const ISOLATED_BUILD_PREFIX = "b2b-turnstile-live-build-";
const NEXT_CONFIG_FILE = "next.config.ts";
const NEXT_CONFIG_BASE_FILE = "next.config.base.ts";
const NODE_MODULES_DIR = "node_modules";

// 仅复制构建所需的非敏感项目配置文件与源码目录，不复制 .env*、.git 或无关目录。
const ISOLATED_BUILD_FILES = [
  "package.json",
  "postcss.config.mjs",
  "tsconfig.json",
  "next-env.d.ts",
  ".browserslistrc",
  "components.json",
  "i18n-locales.config.js",
] as const;

const ISOLATED_BUILD_DIRS = ["src", "messages", "public"] as const;

export interface TurnstileLiveBuildContext {
  readonly buildRoot: string;
  readonly distDir: string;
  readonly absoluteDistDir: string;
}

export interface TurnstileLiveBuildHandle extends TurnstileLiveBuildContext {
  cleanup: () => void;
}

export interface PrepareTurnstileLiveBuildOptions {
  readonly repoRoot: string;
  readonly runBuild: (
    context: TurnstileLiveBuildContext,
  ) => void | Promise<void>;
}

function resolveCommonAncestor(pathA: string, pathB: string): string {
  const rootA = parse(pathA).root;
  if (rootA !== parse(pathB).root) {
    return rootA;
  }
  const partsA = pathA.slice(rootA.length).split(sep).filter(Boolean);
  const partsB = pathB.slice(rootA.length).split(sep).filter(Boolean);
  const shared: string[] = [];
  for (let index = 0; index < Math.min(partsA.length, partsB.length); index++) {
    if (partsA[index] !== partsB[index]) break;
    shared.push(partsA[index] as string);
  }
  return shared.length > 0 ? join(rootA, ...shared) : rootA;
}

function writeIsolatedNextConfigWrapper(
  repoRoot: string,
  buildRoot: string,
): void {
  const sourceConfig = join(repoRoot, NEXT_CONFIG_FILE);
  if (!existsSync(sourceConfig)) return;

  cpSync(sourceConfig, join(buildRoot, NEXT_CONFIG_BASE_FILE));
  const turbopackRoot = resolveCommonAncestor(repoRoot, buildRoot);
  const wrapperSource = `import baseConfig from "./next.config.base";

const ISOLATED_TURBOPACK_ROOT = ${JSON.stringify(turbopackRoot)};

function withIsolatedTurbopackRoot(config: Record<string, unknown>) {
  const existing =
    config.turbopack && typeof config.turbopack === "object"
      ? (config.turbopack as Record<string, unknown>)
      : {};
  return {
    ...config,
    turbopack: {
      ...existing,
      root: ISOLATED_TURBOPACK_ROOT,
    },
  };
}

export default typeof baseConfig === "function"
  ? async (...args: Parameters<typeof baseConfig>) =>
      withIsolatedTurbopackRoot(await baseConfig(...args))
  : withIsolatedTurbopackRoot(baseConfig as Record<string, unknown>);
`;
  writeFileSync(join(buildRoot, NEXT_CONFIG_FILE), wrapperSource, "utf8");
}

function populateIsolatedBuildRoot(repoRoot: string, buildRoot: string): void {
  for (const fileName of ISOLATED_BUILD_FILES) {
    const sourcePath = join(repoRoot, fileName);
    if (existsSync(sourcePath)) {
      cpSync(sourcePath, join(buildRoot, fileName));
    }
  }
  for (const dirName of ISOLATED_BUILD_DIRS) {
    const sourceDir = join(repoRoot, dirName);
    if (existsSync(sourceDir)) {
      cpSync(sourceDir, join(buildRoot, dirName), { recursive: true });
    }
  }
  writeIsolatedNextConfigWrapper(repoRoot, buildRoot);

  const sourceNodeModules = join(repoRoot, NODE_MODULES_DIR);
  if (existsSync(sourceNodeModules)) {
    symlinkSync(sourceNodeModules, join(buildRoot, NODE_MODULES_DIR), "dir");
  }
}

function cleanupIsolatedBuildRoot(buildRoot: string): void {
  // 仅删除本次调用在 OS 临时目录下创建的隔离构建目录，绝不触碰仓库根目录文件。
  if (dirname(buildRoot) === resolve(tmpdir())) {
    rmSync(buildRoot, { recursive: true, force: true });
  }
}

// 为每次 live-mode Turnstile 构建在 OS 临时目录创建独立可写构建根，
// 绝不写入或回滚共享仓库根目录的 tsconfig.json / next-env.d.ts，也无需共享锁。
export async function prepareTurnstileLiveBuild({
  repoRoot,
  runBuild,
}: PrepareTurnstileLiveBuildOptions): Promise<TurnstileLiveBuildHandle> {
  const resolvedRoot = resolve(repoRoot);
  const buildRoot = mkdtempSync(join(tmpdir(), ISOLATED_BUILD_PREFIX));
  const distDir = SHARED_LIVE_DIST_DIR;
  const absoluteDistDir = join(buildRoot, distDir);
  const context: TurnstileLiveBuildContext = {
    buildRoot,
    distDir,
    absoluteDistDir,
  };

  try {
    populateIsolatedBuildRoot(resolvedRoot, buildRoot);
    await runBuild(context);
  } catch (error) {
    cleanupIsolatedBuildRoot(buildRoot);
    throw error;
  }

  return {
    ...context,
    cleanup() {
      cleanupIsolatedBuildRoot(buildRoot);
    },
  };
}
