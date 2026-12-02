import { onRequest as api } from "../functions/api/[[path]]";
import { onRequestGet as sketch } from "../functions/sketch/[id]";

interface Env {
  ASSETS: Fetcher;
  DB: D1Database;
  ROOMS: DurableObjectNamespace;
  TEXTURES: R2Bucket;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const parts = url.pathname.split("/").filter(Boolean);

    if (parts[0] === "api") {
      return api({ request, env, params: { path: parts.slice(1).join("/") }, waitUntil: (promise: Promise<unknown>) => ctx.waitUntil(promise) } as never);
    }

    if (parts[0] === "sketch" && parts[1] && request.method === "GET") {
      return sketch({ request, env, params: { id: parts[1] } } as never);
    }

    return env.ASSETS.fetch(request);
  },
};
