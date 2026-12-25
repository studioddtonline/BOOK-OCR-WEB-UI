import type { Config } from "@react-router/dev/config";
import { APP_ROUTER_BASENAME } from "./src/routing.js";

export default {
  ssr: true,
  basename: APP_ROUTER_BASENAME,
} satisfies Config;
