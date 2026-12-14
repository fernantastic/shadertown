import * as Guest from "./guestLibrary";
import { randomUUID } from "./uuid";
import { closePopupOnBackdrop, confirmPopup } from "./shaderlibrary/popup";

type Account = { id: number; login: string };
type Remote = { gist: string; version: string };
type Checkpoint = Remote & { hash: string };
const ownerKey = "shadertown:github:owner";
const checkpointKey = (owner: string, id: string) => `shadertown:github:${owner}:${id}`;

async function api<T>(path: string, owner: string, method = "GET", data?: object): Promise<T> {
  const send = () => fetch(`/api/github/${path}`, {
    method, headers: { "Content-Type": "application/json", "X-GitHub-Owner": owner },
    body: data && JSON.stringify(data),
  });
  let response = await send();
  if (response.status === 401 && owner) {
    // GitHub rotates refresh tokens. Another tab may already have renewed
    // this session while we were waiting for the lock.
    await navigator.locks.request("shadertown:github-refresh", async () => {
      if (localStorage.getItem(ownerKey) !== owner) throw new Error("GitHub account changed.");
      const current = await fetch("/api/github/me");
      if (current.status !== 401) return;
      const refreshed = await fetch("/api/github/refresh", { method: "POST" });
      if (!refreshed.ok) throw new Error("Reconnect GitHub to continue.");
    });
    response = await send();
  }
  if (response.status === 204) return undefined as T;
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "GitHub unavailable");
  return result;
}

export async function publish(id: string, remove = false) {
  const owner = localStorage.getItem(ownerKey);
  if (!owner) throw new Error("Connect GitHub before publishing.");
  const path = `gallery?id=${encodeURIComponent(id)}`;
  if (remove) {
    await api(path, owner, "DELETE");
    await Guest.publication(id, null);
    return "";
  }
  const project = await Guest.load(id);
  const dependencies = Guest.isSketch(project) ? [] : [...new Set(project.items.flatMap(item => item.sketchId ? [item.sketchId] : []))];
  const sketches = await Promise.all(dependencies.map(async key => {
    const source = key.startsWith("gallery-") ? await galleryProject(key) : await Guest.load(key);
    if (!Guest.isSketch(source)) throw new Error("Missing demo shader.");
    return { ...source, thumbnailUrl: "", note: "", provenance: [] };
  }));
  const { publicLink } = await api<{ publicLink: string }>(path, owner, "PUT", { project, sketches });
  await Guest.publication(id, publicLink);
  return publicLink;
}

export async function galleryProject(id: string) {
  const [key, index] = id.split(".");
  const data = await api<{ project: Guest.Project; dependencies: Guest.Project[] }>(`gallery?id=${encodeURIComponent(key)}`, "");
  const project = index === undefined ? data.project : data.dependencies[Number(index)];
  if (!project || project.id !== id) throw new Error("Gallery project not found.");
  return project;
}

export async function galleryList(kind: "sketch" | "demo") {
  const projects: Guest.Project[] = [];
  for (;;) {
    const page = await api<Guest.Project[]>(`gallery?kind=${kind}&offset=${projects.length}`, "");
    projects.push(...page);
    if (page.length < 20) return projects;
  }
}

async function digest(content: string) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));
  return btoa(String.fromCharCode(...new Uint8Array(hash)));
}

async function upload(owner: string, project: Guest.Project, previous?: Checkpoint) {
  const content = JSON.stringify(project);
  const hash = await digest(content);
  if (hash === previous?.hash || owner !== localStorage.getItem(ownerKey)) return;
  const remote = await api<Remote>(previous ? `gists/${previous.gist}` : "gists", owner,
    previous ? "PATCH" : "POST", { content, version: previous?.version });
  localStorage.setItem(checkpointKey(owner, project.id), JSON.stringify({ ...remote, hash }));
}

async function pull(owner: string, local: Map<string, Guest.Project>) {
  for (let page = 1; ; page++) {
    const { entries, more } = await api<{ entries: { id: string; gist: string }[]; more: boolean }>(`gists?page=${page}`, owner);
    for (const { id, gist } of entries) {
      const key = checkpointKey(owner, id);
      const previous: Checkpoint | null = JSON.parse(localStorage.getItem(key) ?? "null");
      const project = local.get(id);
      // Local deletion must not be undone by the next page load.
      if (!project && previous) continue;
      const remote = await api<{ content: string; version: string }>(`gists/${gist}`, owner);
      if (previous?.gist === gist && previous.version === remote.version) continue;
      const incoming: Guest.Project = JSON.parse(remote.content);
      if (incoming.id !== id || !/^[a-f0-9-]{36}$/.test(id)) throw new Error("Gist project ID mismatch.");
      const hash = await digest(JSON.stringify(incoming));
      if (owner !== localStorage.getItem(ownerKey)) return;
      if (project) {
        const currentHash = await digest(JSON.stringify(project));
        if (currentHash !== hash && previous?.hash !== currentHash) {
          // Both sides changed. Preserve the local edit as a separate project.
          const revisionId = randomUUID();
          const copy = { ...project, id: randomUUID(), revisionId, title: `${project.title} (local copy)`,
            ...(Guest.isSketch(project) && { savedRevisionId: revisionId }), publicLink: null, hasPublicLink: false };
          await Guest.restore(copy);
        }
      }
      await Guest.restore(incoming, project);
      local.set(id, incoming);
      localStorage.setItem(key, JSON.stringify({ gist, version: remote.version, hash }));
    }
    if (!more) break;
  }
}

export async function sync(owner: string, refresh: boolean) {
  await navigator.locks.request("shadertown:github", async () => {
    if (localStorage.getItem(ownerKey) !== owner) return;
    if (refresh) await pull(owner, new Map((await Guest.projects()).map(project => [project.id, project])));
    const failures: string[] = [];
    for (const project of await Guest.projects()) {
      const previous = JSON.parse(localStorage.getItem(checkpointKey(owner, project.id)) ?? "null");
      try {
        await upload(owner, project, previous);
      } catch (cause) {
        failures.push(`${project.title}: ${cause instanceof Error ? cause.message : cause}`);
      }
    }
    if (failures.length) throw new Error(failures.join("\n"));
  });
}

export function initGitHub(button: HTMLButtonElement) {
  let popup: Window | null = null;
  let timer: number | undefined;
  let problem = "";
  const owner = () => localStorage.getItem(ownerKey);
  function render() {
    button.hidden = false;
    button.textContent = !owner() ? "Store on GitHub" : problem ? "GitHub: retry" : "GitHub ✓";
    button.title = problem || (owner() ? "Sync or disconnect GitHub" : "Back up local projects as secret Gists");
  }
  async function run(refresh: boolean) {
    const account = owner();
    if (!account) return;
    button.textContent = "Syncing…";
    try {
      await sync(account, refresh);
      problem = "";
      if (refresh) window.dispatchEvent(new Event("shadertown:restored"));
    } catch (cause) {
      problem = cause instanceof Error ? cause.message : String(cause);
    }
    render();
  }
  function connect() {
    popup = window.open("/api/github/connect", "shadertown-github", "popup,width=600,height=720");
    if (!popup) alert("Allow pop-ups to connect GitHub.");
  }
  window.addEventListener("message", async event => {
    if (!popup || event.source !== popup || event.origin !== location.origin || event.data !== "shadertown:github") return;
    popup = null;
    try {
      const account = await api<Account>("me", "");
      if (!await confirmPopup("Store on GitHub", `Sync all local shaders and demos with @${account.login}? Each project is stored as a secret Gist. Anyone with its link can view it. This also restores projects from GitHub.`, "Start syncing")) {
        await api("disconnect", "", "POST");
        return;
      }
      localStorage.setItem(ownerKey, String(account.id));
      await run(true);
    } catch (cause) { alert(String(cause)); }
  });
  button.onclick = () => {
    const dialog = document.createElement("dialog");
    dialog.className = "popup user-popup";
    dialog.setAttribute("aria-label", "GitHub storage");
    dialog.innerHTML = `<div class="popup-header"><h2>Store on GitHub</h2><button>Close</button></div>
      <div class="user-popup-content">
        <p>Save each shader and demo as a secret Gist. Anyone with the Gist link can read it.</p>
        <p>GitHub’s Gist permission covers all your Gists. Shadertown only syncs its own project files.</p>
        <p role="status"></p>
      </div>`;
    const content = dialog.querySelector(".user-popup-content")!;
    content.querySelector("p[role]")!.textContent = problem || (owner()
      ? "Disconnecting leaves your local projects and Gists intact."
      : "Local saves work without GitHub.");
    dialog.querySelector("button")!.onclick = () => dialog.close();
    const action = (label: string, handler: () => void) => {
      const control = document.createElement("button");
      control.textContent = label;
      control.onclick = () => { dialog.close(); handler(); };
      content.append(control);
    };
    if (owner()) action("Sync now", () => void run(true));
    action(owner() ? "Reconnect GitHub" : "Connect GitHub", connect);
    if (owner()) action("Disconnect", async () => {
      localStorage.removeItem(ownerKey);
      problem = "";
      render();
      await api("disconnect", "", "POST").catch(() => alert("Sync stopped. Reconnect to the network to clear the GitHub session."));
    });
    closePopupOnBackdrop(dialog);
    dialog.onclose = () => dialog.remove();
    document.body.append(dialog);
    dialog.showModal();
  };
  window.addEventListener("shadertown:local-change", () => {
    clearTimeout(timer);
    timer = window.setTimeout(() => void run(false), 800);
  });
  window.addEventListener("online", () => void run(true));
  window.addEventListener("storage", event => { if (event.key === ownerKey) render(); });
  render();
  void run(true);
}
