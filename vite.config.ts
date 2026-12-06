import { reactRouter } from "@react-router/dev/vite";
import { defineConfig } from "vite";
import { APP_BASE_PATH } from "./src/routing.js";

export default defineConfig({
  base: APP_BASE_PATH,
  plugins: [reactRouter()],
  server: { host: "127.0.0.1" },
});
