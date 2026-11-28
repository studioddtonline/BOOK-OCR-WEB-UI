import { index, route } from "@react-router/dev/routes";

export default [
  route("login", "routes/login.tsx"),
  route("logout", "routes/logout.tsx"),
  index("routes/home.tsx"),
  route("records/:id", "routes/record.tsx"),
  route("books/:id", "routes/book.tsx"),
];