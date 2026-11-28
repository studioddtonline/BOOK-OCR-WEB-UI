import { reactRouter } from "@react-router/dev/vite";
import { defineConfig } from "vite";

export default defineConfig({
  base: "/web/",
  plugins: [reactRouter()],
  server: { host: "127.0.0.1" },
});