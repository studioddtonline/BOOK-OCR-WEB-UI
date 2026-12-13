import type { Route } from "./+types/api.search.status";
import { getAuthRuntime, getRuntime } from "../../src/runtime.server.js";
import { createSearchStatusLoader } from "../../src/search-api.server.js";

const handleSearchStatusLoader = createSearchStatusLoader({ getAuthRuntime, getRuntime });

export function loader({ request }: Route.LoaderArgs): Response {
  return handleSearchStatusLoader(request);
}
