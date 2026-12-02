import { enqueueExports } from "../server/showcaseExports";
import { advanceStream } from "../server/advanceShowcaseStream";
import { streamCustomerHost } from "../server/showcaseStream";

export default {
  async scheduled(_controller, env, ctx) {
    if (env.APP_ORIGIN && env.ATPROTO_WORKSPACE_SYNC_TOKEN) {
      ctx.waitUntil(requestWorkspaceSync(env.APP_ORIGIN, env.ATPROTO_WORKSPACE_SYNC_TOKEN));
    }
    if (!env.APP_ORIGIN || !streamCustomerHost(env)) return;
    const features = await fetch(new URL("/features.json", env.APP_ORIGIN));
    if (!features.ok || (await features.json()).useLegacyVideoExportAndPlay !== false) return;
    await enqueueExports(env.DB).run();
    await advanceStream(env);
  },
};

async function requestWorkspaceSync(origin, token) {
  const response = await fetch(new URL("/api/internal/workspace-sync", origin), {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    redirect: "manual",
  });
  await response.body?.cancel();
  if (response.status !== 202) throw new Error(`Workspace sync request failed (${response.status})`);
}
