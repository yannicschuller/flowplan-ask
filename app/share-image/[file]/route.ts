import { SHARE_IMAGE_FILES, shareImageRoute } from "@/lib/site-share-image";

// /share-image/de.png and /share-image/en.png, drawn during the build.
export const dynamic = "force-static";
export const dynamicParams = false;
export const generateStaticParams = () => SHARE_IMAGE_FILES.map((file) => ({ file }));

export const GET = async (_request: Request, ctx: { params: Promise<{ file: string }> }) => shareImageRoute((await ctx.params).file);
