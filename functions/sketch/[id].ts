import { sharePreview, type SharePreviewEnv } from "../../server/sharePreview";

export const onRequestGet: PagesFunction<SharePreviewEnv> = ({ request, env, params }) =>
  sharePreview(request, env, String(params.id ?? ""), "sketch");
