import { handle } from "@/lib/http";
import { adminRoute } from "@/lib/routes";

// GET /api/admin/feedback (README "Admin API"); a path of its own because
// /api/admin/feedback/prompt lives below it.
export const dynamic = "force-dynamic";
const route = (request: Request) => handle(() => adminRoute(request, "feedback"));
export const GET = route;
export const PUT = route;
export const POST = route;
export const DELETE = route;
