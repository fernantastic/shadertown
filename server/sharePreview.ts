import site from "../site.config.json" with { type: "json" };
import { isShowcasePlaybackSlug, type ShareKind } from "../src/publicLinks.ts";

export interface SharePreviewEnv {
  DB?: D1Database;
  ASSETS: Fetcher;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case "&": return "&amp;";
      case "<": return "&lt;";
      case ">": return "&gt;";
      case '"': return "&quot;";
      default: return "&#39;";
    }
  });
}

export async function sharePreview(request: Request, env: SharePreviewEnv, id: string, kind: ShareKind): Promise<Response> {
  const pageUrl = new URL(request.url);
  const token = pageUrl.searchParams.get("public");
  if (!env.DB || isShowcasePlaybackSlug(token)) {
    return env.ASSETS.fetch(new URL("/index.html", request.url));
  }
  const table = kind === "demo" ? "demos" : "sketches";
  const publicVisibility = kind === "demo" ? "visibility = 'professor'" : "visibility = 'professor' AND is_draft = 0";
  const sketch = await env.DB.prepare(
    `SELECT id, title, public_slug, thumbnail IS NOT NULL AS has_thumbnail FROM ${table}
     WHERE (id = ? OR short_id = ?) AND deleted_at IS NULL AND (${publicVisibility} OR public_slug = ?)`,
  ).bind(id, id, token).first<{ id: string; title: string; public_slug: string | null; has_thumbnail: number }>();
  const asset = await env.ASSETS.fetch(new URL("/index.html", request.url));
  if (!sketch || !asset.ok) return asset;

  const title = escapeHtml(sketch.title);
  const description = "I Took This Shaders Class. You Won't Believe What Happened Next.";
  const url = escapeHtml(pageUrl.toString());
  const shareToken = token === sketch.public_slug ? token : null;
  const previewRoute = shareToken
    ? `/api/${kind === "demo" ? "public-demos" : "public"}/${encodeURIComponent(shareToken)}/thumbnail`
    : `/api/${kind === "demo" ? "demo-previews" : "previews"}/${encodeURIComponent(sketch.id)}/thumbnail`;
  const image = sketch.has_thumbnail ? escapeHtml(new URL(previewRoute, pageUrl.origin).toString()) : null;
  const tags = [
    `<meta name="description" content="${description}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:title" content="${title}" />`,
    `<meta property="og:description" content="${description}" />`,
    `<meta property="og:url" content="${url}" />`,
    `<meta name="twitter:card" content="${image ? "summary_large_image" : "summary"}" />`,
    `<meta name="twitter:title" content="${title}" />`,
    `<meta name="twitter:description" content="${description}" />`,
    ...(image ? [
      `<meta property="og:image" content="${image}" />`,
      `<meta name="twitter:image" content="${image}" />`,
    ] : []),
  ].join("\n    ");
  const html = (await asset.text())
    .replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${title} - ${escapeHtml(site.title)}</title>`)
    .replace(/<\/head>/i, `    ${tags}\n    </head>`);
  const headers = new Headers(asset.headers);
  headers.delete("Content-Length");
  headers.delete("Content-Encoding");
  headers.delete("ETag");
  headers.delete("X-Robots-Tag");
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", "private, no-store");
  return new Response(html, { status: asset.status, headers });
}
