// The logic of every public endpoint, on plain Request and Response
// (app/api/** only forwards here; tests call these directly). Each public
// answer – errors included – carries the CORS headers for allowed origins.
import { handle, clientIp, json, readJson, HttpError } from "./http";
import { LIMITS, ipKey, limit } from "./rate-limit";
import { newChallenge, solveChallenge } from "./session";
import { serviceState } from "./status";
import { askRoute } from "./ask";
import { feedbackRoute } from "./feedback";
import { preflight, requireAllowedOrigin, withCors, type OriginScope } from "./cors";
import { configureOn, configureRoute } from "./configure";
import { configureCapBreach } from "./limits";
import { getSettings } from "./settings";
import { one } from "./db";

export { adminRoute } from "./admin";
export { botRoute } from "./bot";

// handle() plus CORS, for the public API.
export async function publicRoute(request: Request, fn: () => Promise<Response> | Response) {
  return withCors(request, await handle(fn));
}
export const optionsRoute = (request: Request, methods: string, scope: OriginScope = "public") => preflight(request, methods, scope);

export function healthRoute() {
  one("SELECT 1");
  return json({ service: "flowplan-ask", status: "ok" });
}

// GET /api/status: no secrets, no numbers. `configure`: whether the
// website's configurator can get a proposal (POST /api/configure).
export function statusRoute() {
  const s = serviceState();
  const configure = configureOn() && !s.budgetReached && !configureCapBreach(getSettings(), 0);
  return json({ docs: s.docs, discord: s.discord, configure, name: "Flo" }, { headers: { "Cache-Control": "public, max-age=60" } });
}

// POST /api/session: {} → a challenge; { challenge, nonce } → a session token.
export async function sessionRoute(request: Request) {
  if (request.method !== "POST") throw new HttpError(405, "method_not_allowed", "Method not allowed.");
  // Sessions for the docs and for the website's configurator.
  requireAllowedOrigin(request, "public");
  const body = await readJson(request, 2048, true);
  const key = ipKey(clientIp(request));
  if (body.challenge === undefined && body.nonce === undefined) {
    limit(`challenge:${key}`, LIMITS.challenge);
    return json(newChallenge());
  }
  limit(`session:${key}`, LIMITS.session);
  return json(solveChallenge(body.challenge, body.nonce));
}

export { askRoute, configureRoute, feedbackRoute };
