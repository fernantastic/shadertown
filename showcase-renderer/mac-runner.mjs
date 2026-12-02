import { site } from "../scripts/site-config.mjs";
import { access, readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import puppeteer from "puppeteer-core";

const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== "--watch")) {
  throw new Error("Usage: node mac-runner.mjs [--watch]");
}
const watch = args.includes("--watch");
const origin = new URL(process.env.SHOWCASE_ORIGIN ?? site.productionOrigin);
if (origin.protocol !== "https:" || origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash) {
  throw new Error("SHOWCASE_ORIGIN must be the HTTPS origin of the showcase app");
}
const token = process.env.SHOWCASE_RUNNER_TOKEN_FILE
  ? (await readFile(process.env.SHOWCASE_RUNNER_TOKEN_FILE, "utf8")).trim()
  : process.env.SHOWCASE_RUNNER_TOKEN?.trim();
if (!token) throw new Error("Set SHOWCASE_RUNNER_TOKEN_FILE or SHOWCASE_RUNNER_TOKEN");
const chrome = process.env.SHOWCASE_CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
await access(chrome);
const shutdown = new AbortController();
for (const name of ["SIGINT", "SIGTERM"]) {
  process.once(name, () => shutdown.abort(new Error("Showcase runner stopped")));
}

class QueueError extends Error {
  constructor(action, status, message) {
    super(`${action} failed (${status})${message ? `: ${message}` : ""}`);
    this.status = status;
  }
}

async function queue(action, data) {
  const response = await fetch(new URL(`/api/showcase-runner/${action}`, origin), {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: data ? JSON.stringify(data) : undefined,
    redirect: "error",
    signal: AbortSignal.timeout(action === "stream" ? 180000 : 30000),
  });
  if (response.status === 204) return;
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw new QueueError(action, response.status, payload?.error);
  if (!payload) throw new Error(`${action} returned an invalid response`);
  return payload;
}

async function render(job) {
  let browser;
  const done = new AbortController();
  const signal = AbortSignal.any([done.signal, shutdown.signal]);
  const heartbeat = (async () => {
    try {
      while (!signal.aborted) {
        await sleep(25000, undefined, { signal });
        await queue("heartbeat", { lease: job.lease });
      }
    } catch (error) {
      if (!signal.aborted) done.abort(error);
    }
  })();
  try {
    browser = await puppeteer.launch({
      executablePath: chrome,
      headless: true,
      protocolTimeout: 30000,
      args: ["--enable-gpu", "--autoplay-policy=no-user-gesture-required"],
    });
    const page = await browser.newPage();
    await page.goto(new URL("/render-host.html", origin).href);
    if (new URL(page.url()).origin !== origin.origin) throw new Error("Render host redirected to another origin");
    await page.evaluate(({ demo_id, lease, aspect, quality }) => {
      window.renderDemo({ demo_id, lease, aspect, quality }).then(
        () => { window.renderResult = { ok: true }; },
        cause => { window.renderResult = { error: String(cause.message || cause) }; },
      );
    }, job);
    const deadline = Date.now() + 60 * 60 * 1000;
    let lastReport = -1;
    while (Date.now() < deadline) {
      signal.throwIfAborted();
      const { result, progress } = await page.evaluate(() => ({
        result: window.renderResult,
        progress: window.renderProgress,
      }));
      if (result) {
        if (!result.ok) throw new Error(result.error);
        await queue("finish", { lease: job.lease });
        console.log(`Uploaded master for ${job.demo_id} revision ${job.revision}`);
        return;
      }
      const percent = progress?.total ? Math.floor(progress.frame / progress.total * 10) * 10 : 0;
      if (percent !== lastReport) {
        console.log(`Rendering ${job.demo_id}: ${percent}%`);
        lastReport = percent;
      }
      await sleep(5000, undefined, { signal });
    }
    throw new Error("Timed out after one hour");
  } catch (error) {
    const failure = signal.reason ?? error;
    const cancelled = shutdown.signal.aborted || failure.status === 409;
    const message = String(failure.message ?? failure).replaceAll(job.lease, "[job]");
    await queue("finish", cancelled ? { lease: job.lease, release: true } : { lease: job.lease, error: message })
      .catch(cause => { if (cause.status !== 409) console.error(`Could not release export: ${cause.message}`); });
    if (!cancelled) console.error(`Export failed for ${job.demo_id}: ${message}`);
  } finally {
    done.abort();
    await browser?.close().catch(() => {});
    await heartbeat;
  }
}

async function runQueue() {
  const renders = new Set();
  let idleSince = Date.now();
  try {
    while (!shutdown.signal.aborted) {
      try {
        if (renders.size === 2) {
          await Promise.race(renders);
          continue;
        }

        const { job } = await queue("claim");
        if (job) {
          const task = render(job).finally(() => {
            renders.delete(task);
            idleSince = Date.now();
          });
          renders.add(task);
          continue;
        }
        if (shutdown.signal.aborted) break;

        const { pending, failed } = await queue("stream");
        if (!watch && pending === 0 && renders.size === 0) {
          console.log(failed ? `${failed} export(s) need attention in the showcase queue.` : "Showcase export queue drained.");
          process.exitCode = failed ? 1 : 0;
          break;
        }
        if (!watch && renders.size === 0 && Date.now() - idleSince > 20 * 60 * 1000) {
          throw new Error(`${pending} export(s) still pending`);
        }
        await sleep(pending || renders.size ? 15000 : 60000, undefined, { signal: shutdown.signal });
      } catch (error) {
        if (shutdown.signal.aborted) break;
        if (!watch || [404, 405, 503].includes(error.status)) throw error;
        console.error(error.message);
        await sleep(60000, undefined, { signal: shutdown.signal }).catch(() => {});
      }
    }
  } finally {
    shutdown.abort();
    await Promise.allSettled(renders);
  }
}

await runQueue();
