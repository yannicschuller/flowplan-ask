import { feedbackRoute, optionsRoute, publicRoute } from "@/lib/routes";

// POST /api/feedback (README "Public API"): a rating of one of Flo's answers.
export const dynamic = "force-dynamic";
export const POST = (request: Request) => publicRoute(request, () => feedbackRoute(request));
export const OPTIONS = (request: Request) => optionsRoute(request, "POST", "ask");
