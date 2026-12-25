# Login redirect and router basename investigation

## Status and scope

This document records the investigation that led to replacing PR #14 with this PR. It distinguishes the regression observed while testing PR #14 from the original session-expiry/re-login symptom.

The evidence below establishes that the `/web` router basename introduced in PR #14 produces an incorrect Single Fetch URL for a root redirect in this deployment. It does **not** establish that this was the cause of the original blank screen on the unmodified `main` branch after a long-idle session expired. That original scenario still requires an end-to-end browser reproduction.

## Deployment contract

The application is published at `https://ddns.s13e.net/web/`.

Caddy routes the application prefix to the Web UI process:

```caddyfile
@web path /web /web/*
handle @web {
    reverse_proxy 127.0.0.1:3100
}
handle {
    reverse_proxy 127.0.0.1:3001
}
```

Consequently, `/web/_.data` is routed to the Web UI, while `/web.data` does not match either `/web` or `/web/*` and falls through to the other handler. The routing configuration is intentional; it should not be broadened to accommodate an incorrectly generated URL.

The canonical public base and React Router basename are both `/web/`. The trailing slash is significant to URL generation for the application root and its Single Fetch requests.

## Observations from the PR #14 browser test

The browser test on PR #14 showed this sequence:

1. `POST /web/login.data` returned HTTP 202.
2. The response body was a React Router Single Fetch redirect payload containing `redirect: "/"` and `status: 302`.
3. The response did not contain an HTTP `Location` header. That is expected for this Single Fetch response format; it is not evidence that the redirect was omitted.
4. The client then requested `GET /web.data`, which returned 404 from the Caddy fallback. The Web UI Node process did not log this request.

This is consistent with the basename change made by PR #14:

- With basename `/web`, resolving the application root `/` produces `/web`.
- React Router Single Fetch appends `.data` when the target pathname does not end in a slash, producing `/web.data`.
- That path is outside the Caddy `/web` and `/web/*` matcher.

With the canonical basename `/web/`:

- Resolving `/` produces `/web/`.
- Single Fetch uses the `/_.data` suffix for a pathname ending in a slash, producing `/web/_.data`.
- That request remains under `/web/*` and is routed to the Web UI.

Relevant React Router 8.5.3 implementation:
- [prependBasename and stripBasename](https://github.com/remix-run/react-router/blob/react-router%408.5.3/packages/react-router/lib/router/utils.ts)
- [Single Fetch URL construction](https://github.com/remix-run/react-router/blob/react-router%408.5.3/packages/react-router/lib/dom/ssr/single-fetch.tsx)
- [Server-side Single Fetch URL normalization](https://github.com/remix-run/react-router/blob/react-router%408.5.3/packages/react-router/lib/server-runtime/urls.ts)

## Lazy Route Discovery and the rejected premise

The PR #14 description claimed that a trailing-slash basename `/web/` cannot match the ancestor path `/web` included in the Lazy Route Discovery manifest request, and therefore the index route is omitted.

That premise was incorrect for the React Router version used by this repository (8.5.3 in the PR #14 lockfile). The `stripBasename()` implementation normalizes the trailing slash for prefix matching and accepts the ancestor path `/web`. The manifest's inclusion of `/web` as an ancestor of `/web/login` is expected; it is not by itself evidence of a route-discovery failure.

The regression test in `src/routing.test.ts` exercises the actual `matchRoutes()` matcher with the configured `APP_BASE_PATH` and verifies that both `/web` (the discovery ancestor) and `/web/` (the canonical root) match the index route.

## Decision

- Keep `APP_BASE_PATH = "/web/"` as the single canonical basename used by React Router.
- Do not introduce a second basename with the trailing slash removed.
- Do not disable Lazy Route Discovery to hide the issue.
- Do not change Caddy routing to proxy `/web.data`.
- Do not replace React Router SPA navigation with ordinary HTML form submission.
- Treat the `/web.data` request as a regression introduced by PR #14's basename change, not as proof that the original session-expiry issue has been solved.

## Browser verification required

After this PR is checked out and built locally, verify the login redirect in the browser Network panel:

1. The manifest request for the login route may include the ancestor path `/web`; this is expected.
2. The login action may POST to `/web/login.data` and return the 202 Single Fetch redirect payload.
3. The follow-up root data request must be `/web/_.data`, **not** `/web.data`.
4. The follow-up request must reach the Web UI process and the application root must render.

Separately reproduce the original long-idle/session-expiry scenario (or a controlled short-TTL equivalent) before claiming that the original symptom is fixed. The test in this PR covers basename matching; it is not a substitute for that end-to-end session lifecycle test.

## Supersedes PR #14

This PR is a clean replacement for [PR #14](https://github.com/studioddtonline/BOOK-OCR-WEB-UI/pull/14). PR #14 changed the router basename based on the incorrect Lazy Route Discovery premise above. Its browser test then exposed the `/web.data` routing regression. This replacement starts from `main`, retains the canonical `/web/` basename, and adds a regression test plus this investigation record.
