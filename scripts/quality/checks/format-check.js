const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

// Prettier 缓存只按文件内容和选项判断，看不到 Tailwind 样式表与插件版本；
// 这些类名排序输入变化时必须丢弃旧缓存，否则未改动的文件会被跳过。
const CACHE_FILE = ".prettiercache";
const INPUTS_FILE = ".prettiercache.meta";
const PRETTIER_CONFIG = "prettier.config.mjs";
const SORTING_PACKAGES = [
  "prettier",
  "prettier-plugin-tailwindcss",
  "tailwindcss",
];
const LOCAL_CSS_IMPORT = /@import\s+["'](\.{1,2}\/[^"']+)["']/g;

function collectStylesheets(file, seen = new Set()) {
  if (seen.has(file)) return seen;
  seen.add(file);
  if (!fs.existsSync(file)) return seen;
  const css = fs.readFileSync(file, "utf8");
  for (const match of css.matchAll(LOCAL_CSS_IMPORT)) {
    collectStylesheets(path.join(path.dirname(file), match[1]), seen);
  }
  return seen;
}

function sortingInputsHash() {
  const config = require(path.resolve(PRETTIER_CONFIG)).default;
  const stylesheets = config.tailwindStylesheet
    ? [...collectStylesheets(path.normalize(config.tailwindStylesheet))]
    : [];
  const hash = createHash("sha256");
  const packageManifests = SORTING_PACKAGES.map((name) =>
    path.join("node_modules", name, "package.json"),
  );
  for (const file of [PRETTIER_CONFIG, ...stylesheets, ...packageManifests]) {
    hash.update(`${file}\0`);
    hash.update(fs.existsSync(file) ? fs.readFileSync(file) : "");
    hash.update("\0");
  }
  return hash.digest("hex");
}

const inputs = sortingInputsHash();
const previousInputs = fs.existsSync(INPUTS_FILE)
  ? fs.readFileSync(INPUTS_FILE, "utf8")
  : "";
if (previousInputs !== inputs) {
  fs.rmSync(CACHE_FILE, { recursive: true, force: true });
  fs.writeFileSync(INPUTS_FILE, inputs);
}

const result = spawnSync(
  process.execPath,
  [
    require.resolve("prettier/bin/prettier.cjs"),
    "--check",
    "--cache",
    "--cache-location",
    CACHE_FILE,
    ".",
  ],
  { stdio: "inherit" },
);
if (result.error) {
  console.error(`[format:check] ${result.error.message}`);
}
process.exitCode = result.status ?? 1;
