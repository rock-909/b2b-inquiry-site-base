const { spawn, spawnSync } = require("node:child_process");

const PARALLEL_CHECKS = [
  { id: "type-check", command: "pnpm", args: ["exec", "tsc", "--noEmit"] },
  { id: "type-check:tests", command: "pnpm", args: ["type-check:tests"] },
  { id: "lint:check", command: "pnpm", args: ["lint:check"] },
  { id: "format:check", command: "pnpm", args: ["format:check"] },
  { id: "test", command: "pnpm", args: ["test"] },
];

const STEP_TIMEOUT_MS = 10 * 60 * 1000;

function formatSeconds(ms) {
  return `${(ms / 1000).toFixed(2)}s`;
}

function runSerialStep(id, command, args, rootDir) {
  const startedAt = Date.now();
  const result = spawnSync(command, args, {
    cwd: rootDir,
    stdio: "inherit",
    timeout: STEP_TIMEOUT_MS,
    killSignal: "SIGKILL",
    env: process.env,
  });

  if (result.error) {
    console.error(`[website:check] FAIL ${id}: ${result.error.message}`);
    return 1;
  }

  const exitCode = result.status ?? 1;
  const elapsed = formatSeconds(Date.now() - startedAt);
  if (exitCode !== 0) {
    console.error(`[website:check] FAIL ${id} (${elapsed}, exit ${exitCode})`);
  } else {
    console.log(`[website:check] PASS ${id} (${elapsed})`);
  }
  return exitCode;
}

function runParallelStep(step, rootDir) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const chunks = [];
    const child = spawn(step.command, step.args, {
      cwd: rootDir,
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env,
    });

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, STEP_TIMEOUT_MS);

    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.on("data", (chunk) => chunks.push(chunk));

    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({
        id: step.id,
        exitCode: 1,
        durationMs: Date.now() - startedAt,
        output: error.message,
      });
    });

    child.on("close", (code, signal) => {
      clearTimeout(timer);
      const output = Buffer.concat(chunks).toString("utf8").trimEnd();
      const timeoutNote = timedOut
        ? `\n[website:check] ${step.id} timed out after ${STEP_TIMEOUT_MS}ms`
        : "";
      const signalNote =
        !timedOut && signal
          ? `\n[website:check] ${step.id} terminated by signal ${signal}`
          : "";
      resolve({
        id: step.id,
        exitCode: timedOut ? 1 : (code ?? 1),
        durationMs: Date.now() - startedAt,
        output: `${output}${timeoutNote}${signalNote}`,
      });
    });
  });
}

async function runWebsiteCheck({ rootDir = process.cwd() } = {}) {
  const totalStart = Date.now();

  const typegenExit = runSerialStep(
    "next typegen",
    "pnpm",
    ["exec", "next", "typegen"],
    rootDir,
  );
  if (typegenExit !== 0) return typegenExit;

  const parallelStart = Date.now();
  const results = await Promise.all(
    PARALLEL_CHECKS.map((step) => runParallelStep(step, rootDir)),
  );
  const failed = results.filter((result) => result.exitCode !== 0);

  for (const result of results) {
    const status = result.exitCode === 0 ? "PASS" : "FAIL";
    const log = result.exitCode === 0 ? console.log : console.error;
    log(
      `[website:check] ${status} ${result.id} (${formatSeconds(result.durationMs)})`,
    );
  }

  if (failed.length > 0) {
    for (const result of failed) {
      console.error(
        `\n=== [website:check] FAILED: ${result.id} (exit ${result.exitCode}) ===`,
      );
      if (result.output) {
        console.error(result.output);
      }
    }
    console.error(
      `\n[website:check] Stopped before pnpm build because ${failed.length} check(s) failed (${formatSeconds(Date.now() - totalStart)}).`,
    );
    return failed[0].exitCode || 1;
  }

  console.log(
    `[website:check] Parallel checks passed (${formatSeconds(Date.now() - parallelStart)})`,
  );

  const buildExit = runSerialStep("build", "pnpm", ["build"], rootDir);
  if (buildExit !== 0) return buildExit;

  console.log(
    `[website:check] All checks passed (${formatSeconds(Date.now() - totalStart)})`,
  );
  return 0;
}

if (require.main === module) {
  runWebsiteCheck().then(
    (status) => {
      process.exitCode = status;
    },
    (error) => {
      console.error("[website:check] Unexpected error:", error);
      process.exitCode = 1;
    },
  );
}

module.exports = {
  PARALLEL_CHECKS,
  runWebsiteCheck,
};
