import { sharePreview, type SharePreviewEnv } from "../../server/sharePreview";

import { studioSketchPrefix } from "../../src/studioIds";

export const onRequestGet: PagesFunction<SharePreviewEnv> = ({ request, env, params }) =>
  String(params.id ?? "").startsWith(studioSketchPrefix)
    ? env.ASSETS.fetch(new URL("/index.html", request.url))
    : sharePreview(request, env, String(params.id ?? ""), "sketch");
