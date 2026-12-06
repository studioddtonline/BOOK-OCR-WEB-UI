import type { ReactNode } from "react";
import { Links, Link, Meta, Outlet, Scripts, isRouteErrorResponse, useRouteError } from "react-router";
import type { LinksFunction, MetaFunction } from "react-router";
import stylesheet from "./app.css?url";
import { APP_BASE_PATH } from "../src/routing.js";

export const links: LinksFunction = () => [{ rel: "stylesheet", href: stylesheet }];
export const meta: MetaFunction = () => [{ title: "BOOK-OCR Web UI" }];

export function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="ja">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <Meta />
        <Links />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

export default function App() {
  return <Outlet />;
}

export function ErrorBoundary() {
  const error = useRouteError();
  let message = "予期しないエラーが発生しました。";
  if (isRouteErrorResponse(error)) {
    message = typeof error.data === "string" ? error.data : error.statusText || message;
  } else if (import.meta.env.DEV && error instanceof Error) {
    message = error.message;
  }
  return (
    <main className="container">
      <h1>エラー</h1>
      <p role="alert">{message}</p>
      <a href={APP_BASE_PATH}>検索画面へ戻る</a>
    </main>
  );
}
