// CORS for the public API: only allowed origins get
// Access-Control-Allow-Origin; no credentials (there are no cookies). Two
// lists: ASK_ALLOWED_ORIGINS (default https://docs.flowplan.org) may ask
// questions, ASK_CONFIGURE_ORIGINS (default https://flowplan.org, the
// website's configurator) may ask for feature proposals; both may get a
// session and read the status. A browser request from an origin a path does
// not allow is refused outright. The admin API sends no CORS headers at all.
import { config } from "./config";
import { HttpError } from "./http";

// Which origins a path accepts: "ask" (questions), "configure" (the
// configurator) or "public" (both: sessions, status, preflights of shared paths).
export type OriginScope = "ask" | "configure" | "public";
const originsFor = (scope: OriginScope) =>
  scope === "ask" ? config.allowedOrigins() : scope === "configure" ? config.configureOrigins() : config.publicOrigins();

export function allowedOrigin(request: Request, scope: OriginScope = "public"): string | null {
  const origin = request.headers.get("origin");
  return origin && originsFor(scope).has(origin) ? origin : null;
}

// A request that carries an Origin header must come from one the path allows.
export function requireAllowedOrigin(request: Request, scope: OriginScope = "ask") {
  const origin = request.headers.get("origin");
  if (origin && !allowedOrigin(request, scope)) throw new HttpError(403, "cross_origin", "Origin not allowed.");
}

// The answer's CORS headers: for every origin of the public API (a path
// that refused the origin answered 403 already).
export function withCors(request: Request, response: Response) {
  const origin = allowedOrigin(request);
  const headers = new Headers(response.headers);
  headers.append("Vary", "Origin");
  if (origin) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Expose-Headers", "Retry-After");
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

// OPTIONS: the preflight, only for the origins the path accepts.
export function preflight(request: Request, methods: string, scope: OriginScope = "public") {
  const origin = allowedOrigin(request, scope);
  if (!origin) return new Response(null, { status: 403, headers: { Vary: "Origin", "Cache-Control": "no-store" } });
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": methods,
      "Access-Control-Allow-Headers": "Content-Type, X-Ask-Session",
      "Access-Control-Max-Age": "600",
      Vary: "Origin",
    },
  });
}
