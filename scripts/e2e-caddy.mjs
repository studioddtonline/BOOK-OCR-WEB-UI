import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";

const caddyfile = resolve("e2e/fixtures/Caddyfile");
const stateDir = mkdtempSync(join(tmpdir(), "book-ocr-caddy-e2e-"));
const dataDir = join(stateDir, "data");
const configDir = join(stateDir, "config");
mkdirSync(dataDir, { recursive: true });
mkdirSync(configDir, { recursive: true });

const env = {
  ...process.env,
  XDG_DATA_HOME: dataDir,
  XDG_CONFIG_HOME: configDir,
};

let child;
let stopping = false;
let finished = false;

function finish(code) {
  if (finished) return;
  finished = true;
  rmSync(stateDir, { recursive: true, force: true });
  process.exitCode = code;
}

function start(command, args, childEnv, allowDockerFallback = false) {
  child = spawn(command, args, { env: childEnv, stdio: "inherit" });
  child.once("error", (error) => {
    if (allowDockerFallback && error.code === "ENOENT" && !stopping) {
      console.log("[e2e-caddy] Caddy binary not found; using pinned Docker image caddy:2.10.2-alpine");
      start("docker", [
        "run", "--rm", "--network", "host",
        "--volume", `${caddyfile}:/etc/caddy/Caddyfile:ro`,
        "--volume", `${dataDir}:/data`,
        "--volume", `${configDir}:/config`,
        "--env", "XDG_DATA_HOME=/data",
        "--env", "XDG_CONFIG_HOME=/config",
        "caddy:2.10.2-alpine",
        "caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile",
      ], process.env);
      return;
    }
    console.error("[e2e-caddy] Failed to start Caddy:", error);
    finish(1);
  });
  child.once("exit", (code, signal) => {
    if (stopping) {
      finish(0);
      return;
    }
    if (code !== 0) {
      console.error(`[e2e-caddy] Caddy exited with code=${code}, signal=${signal}`);
    }
    finish(code ?? 1);
  });
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    stopping = true;
    child?.kill(signal);
  });
}

const binary = process.env.CADDY_BIN ?? "caddy";
start(
  binary,
  ["run", "--config", caddyfile, "--adapter", "caddyfile"],
  env,
  !process.env.CADDY_BIN,
);
