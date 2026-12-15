import { handle } from "@/lib/http";
import { adminRoute } from "@/lib/routes";

// GET /api/admin/feedback/prompt (README "Admin API").
export const dynamic = "force-dynamic";
const route = (request: Request) => handle(() => adminRoute(request, "feedback/prompt"));
export const GET = route;
export const PUT = route;
export const POST = route;
export const DELETE = route;
