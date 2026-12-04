import { execFileSync } from "node:child_process";
import { site } from "./site-config.mjs";

const app = `${site.slug}-jetstream`;
execFileSync(process.env.FLYCTL || "flyctl", [
  "deploy", "-a", app, "--ha=false", "--strategy", "immediate",
  "--env", `APP_ORIGIN=${site.productionOrigin}`,
  "--env", `JETSTREAM_SPACES_PUBLIC_ORIGIN=https://${app}.fly.dev`,
], { cwd: new URL("../jetstream/", import.meta.url), stdio: "inherit" });
