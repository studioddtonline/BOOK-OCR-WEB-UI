import { index, route } from "@react-router/dev/routes";
import { APP_ROUTE_PATHS } from "../src/routing.js";

export default [
  route(APP_ROUTE_PATHS.login, "routes/login.tsx"),
  route(APP_ROUTE_PATHS.logout, "routes/logout.tsx"),
  route(APP_ROUTE_PATHS.searchApi, "routes/api.search.tsx"),
  route(APP_ROUTE_PATHS.searchStatusApi, "routes/api.search.status.tsx"),
  index("routes/home.tsx"),
  route(APP_ROUTE_PATHS.record, "routes/record.tsx"),
  route(APP_ROUTE_PATHS.book, "routes/book.tsx"),
];
