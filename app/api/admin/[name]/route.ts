import { handle } from "@/lib/http";
import { adminRoute } from "@/lib/routes";

// /api/admin/settings | summary | usage | topics | blocklist | log | insights | insight-handled | handled-topics | feedback-handled | export (README "Admin API");
// /api/admin/feedback and /api/admin/feedback/prompt have their own route files.
export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ name: string }> };
const route = async (request: Request, ctx: Ctx) => {
  const { name } = await ctx.params;
  return handle(() => adminRoute(request, name));
};
export const GET = route;
export const PUT = route;
export const POST = route;
export const DELETE = route;
