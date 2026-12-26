const { spawn, spawnSync } = require("node:child_process");

const PARALLEL_CHECKS = [
  ["exec", "tsc", "--noEmit"],
  ["type-check:tests"],
  ["lint:check"],
  ["format:check"],
  ["content:check"],
  ["test"],
];

function runSerial(args) {
  const result = spawnSync("pnpm", args, { stdio: "inherit" });
  if (result.error) {
    console.error(
      `[website:check] pnpm ${args.join(" ")}: ${result.error.message}`,
    );
  }
  return result.status ?? 1;
}

function runParallel(args) {
  return new Promise((resolve) => {
    const child = spawn("pnpm", args, { stdio: "inherit" });
    child.on("error", (error) => {
      console.error(`[website:check] pnpm ${args.join(" ")}: ${error.message}`);
      resolve(1);
    });
    child.on("close", (code) => resolve(code ?? 1));
  });
}

async function main() {
  const typegenExit = runSerial(["exec", "next", "typegen"]);
  if (typegenExit !== 0) return typegenExit;

  const exitCodes = await Promise.all(PARALLEL_CHECKS.map(runParallel));
  const failed = PARALLEL_CHECKS.filter((_, index) => exitCodes[index] !== 0);
  if (failed.length > 0) {
    for (const args of failed) {
      console.error(`[website:check] FAILED: pnpm ${args.join(" ")}`);
    }
    return exitCodes.find((code) => code !== 0);
  }

  return runSerial(["build"]);
}

main().then((status) => {
  process.exitCode = status;
});
