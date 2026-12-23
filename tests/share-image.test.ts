import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { SHARE_IMAGE_FILES, shareImageRoute, shareMetadata, siteShareImage } from "../lib/site-share-image";
import { drawable, renderShareImage } from "../lib/share-image";

test("one preview image per language, everything else is a 404", async () => {
  const real = globalThis.fetch;
  const asked: string[] = [];
  globalThis.fetch = (async (url: unknown) => {
    asked.push(String(url));
    throw new Error("no network");
  }) as typeof fetch;
  try {
    for (const file of SHARE_IMAGE_FILES) {
      const response = await shareImageRoute(file);
      assert.equal(response.headers.get("content-type"), "image/png");
      const { width, height, format } = await sharp(Buffer.from(await response.arrayBuffer())).metadata();
      assert.deepEqual([width, height, format], [1200, 630, "png"]);
    }
    // Characters the fonts lack are never asked of Google Fonts.
    await renderShareImage({ title: "数据库 Базы", text: "👩‍💻 ✓", meta: "🚀" });
  } finally {
    globalThis.fetch = real;
  }
  assert.deepEqual(asked.filter((url) => /^https?:/.test(url)), []);
  assert.equal((await shareImageRoute("fr.png")).status, 404);
});

test("every text of the images can be drawn, and the metadata names the image", () => {
  for (const locale of ["de", "en"] as const) {
    const { title, text, meta } = siteShareImage(locale);
    for (const value of [title, text, meta]) assert.equal(drawable(value), value);
    assert.ok(text!.length <= 96, "the image cuts a longer text");
    const url = `/share-image/${locale}.png?v=1`;
    const { openGraph, twitter } = shareMetadata(locale);
    assert.equal((openGraph!.images as { url: string }[])[0].url, url);
    assert.deepEqual(twitter!.images, [url]);
  }
});
