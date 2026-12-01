import { enqueueExports } from "../server/showcaseExports";
import { advanceStream } from "../server/advanceShowcaseStream";

export default {
  async scheduled(_controller, env) {
    if (!env.APP_ORIGIN || !env.STREAM_ACCOUNT_ID || !env.STREAM_API_TOKEN) return;
    const features = await fetch(new URL("/features.json", env.APP_ORIGIN));
    if (!features.ok || (await features.json()).useLegacyVideoExportAndPlay !== false) return;
    await enqueueExports(env.DB).run();
    await advanceStream(env);
  },
};
