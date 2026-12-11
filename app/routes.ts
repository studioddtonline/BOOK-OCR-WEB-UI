import { index, route } from "@react-router/dev/routes";

export default [
  route("login", "routes/login.tsx"),
  route("logout", "routes/logout.tsx"),
  route("api/search", "routes/api.search.tsx"),
  route("api/search/status", "routes/api.search.status.tsx"),
  index("routes/home.tsx"),
  route("records/:id", "routes/record.tsx"),
  route("books/:id", "routes/book.tsx"),
];