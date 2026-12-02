import { syncWorkspace } from "../server/workspaceSync";
import { enqueueExports } from "../server/showcaseExports";
import { advanceStream } from "../server/advanceShowcaseStream";
import { streamCustomerHost } from "../server/showcaseStream";

export default {
  async scheduled(_controller, env, ctx) {
    if (env.APP_ORIGIN) ctx.waitUntil(syncWorkspace(env, env.APP_ORIGIN));
    if (!env.APP_ORIGIN || !streamCustomerHost(env)) return;
    const features = await fetch(new URL("/features.json", env.APP_ORIGIN));
    if (!features.ok || (await features.json()).useLegacyVideoExportAndPlay !== false) return;
    await enqueueExports(env.DB).run();
    await advanceStream(env);
  },
};
