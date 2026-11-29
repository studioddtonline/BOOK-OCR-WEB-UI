import express from "express";
import { createRequestHandler } from "@react-router/express";
import { readFileSync } from "node:fs";
import { resolve, join, posix } from "node:path";
import { pathToFileURL } from "node:url";

const configPath = resolve(process.env.WEB_UI_CONFIG_PATH ?? "config/config.json");
const config = JSON.parse(readFileSync(configPath, "utf8"));
const buildPath = resolve("build/server/index.js");
const build = await import(pathToFileURL(buildPath).href);

const app = express();
app.disable("x-powered-by");

// Caddy is the only reverse proxy and connects over loopback.
// Trust forwarded host/protocol headers only from this local proxy.
app.set("trust proxy", "loopback");

const assetsBuildDirectory = resolve(build.assetsBuildDirectory);
const publicPath = new URL(build.publicPath, "http://localhost").pathname;

app.use(
  posix.join(publicPath, "assets"),
  express.static(join(assetsBuildDirectory, "assets"), {
    immutable: true,
    maxAge: "1y",
  }),
);
app.use(publicPath, express.static(assetsBuildDirectory));
app.use(express.static("public", { maxAge: "1h" }));
app.use("/.well-known", express.static(join(assetsBuildDirectory, ".well-known")));

app.use((request, response, next) => {
  const startedAt = process.hrtime.bigint();
  response.once("finish", () => {
    const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
    console.log(
      `${request.method} ${request.originalUrl} ${response.statusCode} ${elapsedMs.toFixed(1)} ms`,
    );
  });
  next();
});

app.all(
  "/{*splat}",
  createRequestHandler({
    build,
    mode: process.env.NODE_ENV ?? "production",
  }),
);

const server = app.listen(
  Number(config.server?.port ?? 3100),
  String(config.server?.host ?? "127.0.0.1"),
  () => {
    console.log(
      `[book-ocr-web-ui] listening on ${config.server?.host ?? "127.0.0.1"}:${config.server?.port ?? 3100}`,
    );
  },
);

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.once(signal, () => {
    server.close((error) => {
      if (error) {
        console.error(error);
        process.exitCode = 1;
      }
    });
  });
}