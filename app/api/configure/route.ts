import { configureRoute, optionsRoute, publicRoute } from "@/lib/routes";

// POST /api/configure (README "Public API"): a feature proposal for the website's configurator.
export const dynamic = "force-dynamic";
export const POST = (request: Request) => publicRoute(request, () => configureRoute(request));
export const OPTIONS = (request: Request) => optionsRoute(request, "POST", "configure");
