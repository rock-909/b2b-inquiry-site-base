/* eslint-disable security/detect-non-literal-fs-filename -- 仅从受控仓库根目录只读复制白名单构建输入到 OS 临时隔离构建目录 */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import {
  dirname,
  isAbsolute,
  join,
  parse,
  relative,
  resolve,
  sep,
} from "node:path";

export const SHARED_LIVE_DIST_DIR = ".next-e2e-turnstile";

const ISOLATED_BUILD_PREFIX = "b2b-turnstile-live-build-";
const NEXT_CONFIG_FILE = "next.config.ts";
const NEXT_CONFIG_BASE_FILE = "next.config.base.ts";
const NODE_MODULES_DIR = "node_modules";
const NEXT_CLI_RELATIVE_PATH = join(
  "node_modules",
  "next",
  "dist",
  "bin",
  "next",
);

// 仅复制构建所需的非敏感项目配置文件、冻结锁文件与源码目录，严禁复制 .env*、.git 或无关目录。
const ISOLATED_BUILD_FILES = [
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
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

function copyPrivateFileBytes(sourcePath: string, targetPath: string): void {
  // 始终读取目标文件的真实字节并写入独立常规文件，严禁保留指向原文件的可写软链。
  const bytes = readFileSync(sourcePath);
  writeFileSync(targetPath, bytes);
  const targetStat = lstatSync(targetPath);
  if (targetStat.isSymbolicLink() || !targetStat.isFile()) {
    throw new Error(
      `Isolated build file must be a private regular file, not a symlink: ${targetPath}`,
    );
  }
}

function writeIsolatedNextConfigWrapper(
  repoRoot: string,
  buildRoot: string,
): void {
  const sourceConfig = join(repoRoot, NEXT_CONFIG_FILE);
  if (!hasPathEntry(sourceConfig)) return;

  copyPrivateFileBytes(sourceConfig, join(buildRoot, NEXT_CONFIG_BASE_FILE));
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

function copyPrivateDirectoryTree(sourceDir: string, targetDir: string): void {
  const sourceStat = statSync(sourceDir);
  if (!sourceStat.isDirectory()) {
    throw new Error(`Expected directory in isolated build root: ${sourceDir}`);
  }
  mkdirSync(targetDir, { recursive: true });
  for (const entryName of readdirSync(sourceDir)) {
    const entrySource = join(sourceDir, entryName);
    const entryTarget = join(targetDir, entryName);
    const entryStat = statSync(entrySource);
    if (entryStat.isDirectory()) {
      copyPrivateDirectoryTree(entrySource, entryTarget);
    } else if (entryStat.isFile()) {
      copyPrivateFileBytes(entrySource, entryTarget);
    }
  }
}

function populateIsolatedBuildRoot(repoRoot: string, buildRoot: string): void {
  for (const fileName of ISOLATED_BUILD_FILES) {
    const sourcePath = join(repoRoot, fileName);
    if (hasPathEntry(sourcePath)) {
      copyPrivateFileBytes(sourcePath, join(buildRoot, fileName));
    }
  }
  for (const dirName of ISOLATED_BUILD_DIRS) {
    const sourceDir = join(repoRoot, dirName);
    if (hasPathEntry(sourceDir)) {
      // 始终逐项读取真实字节并物化为隔离根内的私有常规目录/文件，避免后续测试夹具写入通过共享软链写回原件。
      copyPrivateDirectoryTree(sourceDir, join(buildRoot, dirName));
    }
  }
  writeIsolatedNextConfigWrapper(repoRoot, buildRoot);

  const sourceNodeModules = join(repoRoot, NODE_MODULES_DIR);
  if (existsSync(sourceNodeModules)) {
    symlinkSync(sourceNodeModules, join(buildRoot, NODE_MODULES_DIR), "dir");
  }
}

// 仅允许向私有隔离构建根内写入常规文件：逐级校验父目录与目标均不为软链且规范路径严格位于 buildRoot 内。
export function writeIsolatedBuildFile(
  buildRoot: string,
  relativePath: string,
  content: string | Uint8Array,
): string {
  if (isAbsolute(relativePath)) {
    throw new Error(
      `Isolated build write must use a relative path inside buildRoot: ${relativePath}`,
    );
  }
  const canonicalBuildRoot = realpathSync(buildRoot);
  const targetPath = resolve(canonicalBuildRoot, relativePath);
  const relFromRoot = relative(canonicalBuildRoot, targetPath);
  if (
    relFromRoot === "" ||
    relFromRoot === ".." ||
    relFromRoot.startsWith(`..${sep}`) ||
    isAbsolute(relFromRoot)
  ) {
    throw new Error(
      `Refusing isolated build write outside buildRoot: ${relativePath}`,
    );
  }

  const segments = relFromRoot.split(sep).filter(Boolean);
  let currentDir = canonicalBuildRoot;
  for (const dirSegment of segments.slice(0, -1)) {
    currentDir = join(currentDir, dirSegment);
    if (hasPathEntry(currentDir)) {
      const stat = lstatSync(currentDir);
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw new Error(
          `Refusing isolated build write through non-private parent directory: ${currentDir}`,
        );
      }
    } else {
      mkdirSync(currentDir);
    }
  }

  const canonicalParent = realpathSync(dirname(targetPath));
  if (
    canonicalParent !== canonicalBuildRoot &&
    !canonicalParent.startsWith(`${canonicalBuildRoot}${sep}`)
  ) {
    throw new Error(
      `Refusing isolated build write whose parent resolves outside buildRoot: ${canonicalParent}`,
    );
  }

  if (hasPathEntry(targetPath)) {
    const existingStat = lstatSync(targetPath);
    if (existingStat.isSymbolicLink() || !existingStat.isFile()) {
      throw new Error(
        `Refusing isolated build write to symlink or non-regular target: ${targetPath}`,
      );
    }
  }

  if (typeof content === "string") {
    writeFileSync(targetPath, content, "utf8");
  } else {
    writeFileSync(targetPath, content);
  }

  const writtenStat = lstatSync(targetPath);
  const canonicalTarget = realpathSync(targetPath);
  if (
    writtenStat.isSymbolicLink() ||
    !writtenStat.isFile() ||
    !canonicalTarget.startsWith(`${canonicalBuildRoot}${sep}`)
  ) {
    throw new Error(
      `Isolated build write did not produce a private regular file inside buildRoot: ${targetPath}`,
    );
  }
  return targetPath;
}

// 解析隔离构建根内已安装的 Next CLI 入口，直接由当前 Node 运行，不触发 pnpm 重新配置或网络访问。
export function resolveInstalledNextCli(buildRoot: string): string {
  const nextCliPath = join(buildRoot, NEXT_CLI_RELATIVE_PATH);
  if (!existsSync(nextCliPath)) {
    throw new Error(
      `Installed Next CLI binary not found in isolated build root: ${nextCliPath}`,
    );
  }
  return nextCliPath;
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
