import type { Config } from "@react-router/dev/config";
import { APP_BASE_PATH } from "./src/routing.js";

export default {
  ssr: true,
  basename: APP_BASE_PATH,
  routeDiscovery: {
    mode: "initial",
  },
} satisfies Config;
