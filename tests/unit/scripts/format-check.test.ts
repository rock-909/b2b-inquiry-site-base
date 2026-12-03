import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
const REPO_FILES = [
  "package.json",
  "prettier.config.mjs",
  ".prettierignore",
  "src/app/globals.css",
  "src/app/theme.css",
  "scripts/quality/checks/format-check.js",
];
const COMPONENT = "src/components/badge.tsx";
const ROOT_FILE = "site.config.ts";
const CACHE_TIMEOUT_MS = 60_000;

const fixtures: string[] = [];

function createRepoFixture(): string {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "b2b-format-check-"));
  fixtures.push(rootDir);
  for (const relativePath of REPO_FILES) {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- 固定仓库文件复制进测试自有临时目录
    fs.mkdirSync(path.dirname(path.join(rootDir, relativePath)), {
      recursive: true,
    });
    fs.copyFileSync(
      path.join(REPO_ROOT, relativePath),
      path.join(rootDir, relativePath),
    );
  }
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- 路径位于测试自有临时目录
  fs.symlinkSync(
    path.join(REPO_ROOT, "node_modules"),
    path.join(rootDir, "node_modules"),
  );
  return rootDir;
}

function write(rootDir: string, relativePath: string, content: string) {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- 路径位于测试自有临时目录
  fs.mkdirSync(path.dirname(path.join(rootDir, relativePath)), {
    recursive: true,
  });
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- 路径位于测试自有临时目录
  fs.writeFileSync(path.join(rootDir, relativePath), content);
}

function formatCheck(rootDir: string) {
  const result = spawnSync("pnpm", ["run", "--silent", "format:check"], {
    cwd: rootDir,
    encoding: "utf8",
  });
  const flagged = `${result.stdout}${result.stderr}`
    .split("\n")
    .flatMap((line) => /^\[warn\] (\S+)$/u.exec(line.trim())?.[1] ?? []);
  return { status: result.status, flagged };
}

afterEach(() => {
  for (const rootDir of fixtures.splice(0)) {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

// format:check 是全仓 Prettier 门禁：检查范围内的格式错误必须让命令失败，
// 缓存不得让 Tailwind 类名排序输入（样式表）变化后的旧结果继续通过。
describe("pnpm format:check", () => {
  it(
    "fails on a misformatted file and passes with a populated cache once fixed",
    () => {
      const rootDir = createRepoFixture();
      write(rootDir, COMPONENT, "export const  Badge=()=>null\n");

      expect(formatCheck(rootDir)).toEqual({ status: 1, flagged: [COMPONENT] });

      write(rootDir, COMPONENT, "export const Badge = () => null;\n");

      expect(formatCheck(rootDir)).toEqual({ status: 0, flagged: [] });
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- 路径位于测试自有临时目录
      expect(fs.statSync(path.join(rootDir, ".prettiercache")).isFile()).toBe(
        true,
      );
    },
    CACHE_TIMEOUT_MS,
  );

  it(
    "checks files at the repository root, not only under src",
    () => {
      const rootDir = createRepoFixture();
      write(rootDir, ROOT_FILE, "export const  site={}\n");

      expect(formatCheck(rootDir)).toEqual({ status: 1, flagged: [ROOT_FILE] });

      write(rootDir, ROOT_FILE, "export const site = {};\n");

      expect(formatCheck(rootDir)).toEqual({ status: 0, flagged: [] });
    },
    CACHE_TIMEOUT_MS,
  );

  it(
    "rechecks cached files when the Tailwind stylesheet changes class order",
    () => {
      const rootDir = createRepoFixture();
      // Tailwind 插件把未知类排在已知工具类之前；注册为 @utility 后它变成已知类，排到 p-4 之后。
      write(
        rootDir,
        COMPONENT,
        'export const Badge = () => <div className="brand-badge p-4" />;\n',
      );

      expect(formatCheck(rootDir)).toEqual({ status: 0, flagged: [] });

      // eslint-disable-next-line security/detect-non-literal-fs-filename -- 路径位于测试自有临时目录
      fs.appendFileSync(
        path.join(rootDir, "src/app/globals.css"),
        "\n@utility brand-badge {\n  color: red;\n}\n",
      );

      expect(formatCheck(rootDir)).toEqual({ status: 1, flagged: [COMPONENT] });

      write(
        rootDir,
        COMPONENT,
        'export const Badge = () => <div className="p-4 brand-badge" />;\n',
      );

      expect(formatCheck(rootDir)).toEqual({ status: 0, flagged: [] });
    },
    CACHE_TIMEOUT_MS,
  );
});
