import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const configPath = resolve(process.env.WEB_UI_CONFIG_PATH ?? "config/config.json");
const config = JSON.parse(readFileSync(configPath, "utf8"));
const child = spawn("react-router-serve", ["./build/server/index.js"], {
  stdio: "inherit",
  env: {
    ...process.env,
    HOST: String(config.server?.host ?? "127.0.0.1"),
    PORT: String(config.server?.port ?? 3100),
  },
});
child.on("error", (error) => {
  console.error("Failed to start React Router server:", error.message);
  process.exitCode = 1;
});
child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exitCode = code ?? 1;
});