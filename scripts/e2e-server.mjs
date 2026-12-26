import { spawn } from "node:child_process";
import { rmSync } from "node:fs";

const fixtureDir = process.env.E2E_FIXTURE_DIR;
if (!fixtureDir) throw new Error("E2E_FIXTURE_DIR is required");

const child = spawn(process.execPath, ["scripts/start.mjs"], {
  cwd: process.cwd(),
  env: process.env,
  stdio: "inherit",
});

let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    if (stopping) return;
    stopping = true;
    child.kill(signal);
  });
}

let exitCode = 1;
try {
  exitCode = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
} finally {
  rmSync(fixtureDir, { recursive: true, force: true });
}
process.exitCode = Number(exitCode);
