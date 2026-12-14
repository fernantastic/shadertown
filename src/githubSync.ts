import * as Guest from "./guestLibrary";
import { ownerKey } from "./guestLibrary";
import { refreshGuestProfile } from "./online";
import { randomUUID } from "./uuid";
import { closePopupOnBackdrop } from "./shaderlibrary/popup";

type Account = { id: number; login: string };
type Remote = { gist: string; version: string };
type Checkpoint = Remote & { hash: string };
const checkpointKey = (owner: string, id: string) => `shadertown:github:${owner}:${id}`;

async function api<T>(path: string, owner: string, method = "GET", data?: object): Promise<T> {
  const send = () => fetch(`/api/github/${path}`, {
    method, headers: { "Content-Type": "application/json", "X-GitHub-Owner": owner },
    signal: AbortSignal.timeout(30000),
    body: data && JSON.stringify(data),
  });
  let response = await send();
  if (response.status === 401 && owner) {
    // GitHub rotates refresh tokens. Another tab may already have renewed
    // this session while we were waiting for the lock.
    await navigator.locks.request("shadertown:github-refresh", async () => {
      if (localStorage.getItem(ownerKey) !== owner) throw new Error("GitHub account changed.");
      const current = await fetch("/api/github/me", { signal: AbortSignal.timeout(30000) });
      if (current.status !== 401) return;
      const refreshed = await fetch("/api/github/refresh", { method: "POST", signal: AbortSignal.timeout(30000) });
      if (!refreshed.ok) throw new Error("Reconnect GitHub to continue.");
    });
    response = await send();
  }
  if (response.status === 204) return undefined as T;
  if (response.status === 401) throw new Error("Reconnect GitHub to continue.");
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "GitHub unavailable");
  return result;
}

export async function galleryAccess() {
  const owner = localStorage.getItem(ownerKey);
  if (!owner) return null;
  return api<{ admin: boolean; owned: string[]; published: string[] }>("gallery-access", owner);
}

export async function shareSnapshot(id: string, destination: "gallery" | "links", remove = false) {
  const owner = localStorage.getItem(ownerKey);
  if (!owner) throw new Error(destination === "gallery" ? "Connect GitHub before publishing." : "Connect GitHub to manage links.");
  const path = `${destination}?id=${encodeURIComponent(id)}`;
  if (remove) {
    await api(path, owner, "DELETE");
    if (destination === "links") await Guest.publication(id, null);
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
  if (destination === "links") await Guest.publication(id, publicLink);
  return publicLink;
}

export async function galleryProject(id: string) {
  const [key, index] = id.split(".");
  const route = key.startsWith("gallery-link-") ? "links" : "gallery";
  const data = await api<{ project: Guest.Project; dependencies: Guest.Project[] }>(`${route}?id=${encodeURIComponent(key)}`, "");
  const project = index === undefined ? data.project : data.dependencies[Number(index)];
  if (!project || project.id !== id) throw new Error("Gallery project not found.");
  return project;
}

export async function galleryList(kind: "sketch" | "demo", teacher = false) {
  const projects: Guest.Project[] = [];
  for (;;) {
    const page = await api<Guest.Project[]>(`gallery?kind=${kind}&offset=${projects.length}${teacher ? "&teacher=1" : ""}`, "");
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
    if (!account) return "GitHub account changed.";
    button.textContent = "Syncing…";
    try {
      if (refresh && !Guest.profile().githubLogin) {
        const linked = await api<Account>("me", account);
        if (String(linked.id) !== account || owner() !== account) throw new Error("GitHub account changed.");
        Guest.linkGitHub(linked);
        await refreshGuestProfile();
      }
      await sync(account, refresh);
      if (account !== owner()) return "GitHub account changed.";
      problem = "";
      if (refresh) window.dispatchEvent(new Event("shadertown:restored"));
    } catch (cause) {
      problem = cause instanceof Error ? cause.message : String(cause);
    }
    render();
    return problem;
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
      showStorage(account);
    } catch (cause) { alert(String(cause)); }
  });
  function showStorage(account?: Account) {
    let busy = false;
    let awaitingConsent = !!account;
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
    const status = content.querySelector<HTMLElement>("p[role]")!;
    const heading = dialog.querySelector("h2")!;
    const close = dialog.querySelector("button")!;
    status.textContent = account ? `Sync all local shaders and demos with @${account.login}? This also restores projects from GitHub.` : problem || (owner()
      ? "Disconnecting leaves your local projects and Gists intact."
      : "Local saves work without GitHub.");
    close.textContent = account ? "Cancel" : "Close";
    close.onclick = () => dialog.close();
    const action = (label: string, handler: () => void) => {
      const control = document.createElement("button");
      control.textContent = label;
      control.onclick = handler;
      content.append(control);
    };
    const authorize = () => { dialog.close(); connect(); };
    async function start() {
      busy = true;
      awaitingConsent = false;
      close.disabled = true;
      close.textContent = "Close";
      heading.textContent = "Syncing…";
      status.textContent = "Checking GitHub for changes and saving your local projects.";
      content.replaceChildren(status);
      let failure: string;
      try {
        if (account) {
          Guest.linkGitHub(account);
          await refreshGuestProfile();
        }
        failure = await run(true);
      } catch (cause) {
        failure = cause instanceof Error ? cause.message : String(cause);
      }
      if (!failure) {
        heading.textContent = "Sync complete";
        status.textContent = "Your shaders and demos are up to date. Future changes will sync automatically when you save.";
      } else {
        heading.textContent = "Sync incomplete";
        const reconnect = /Reconnect GitHub|account changed|GitHub request failed \(403\)/i.test(failure);
        const tooLarge = /size limit|too large/i.test(failure);
        const next = reconnect ? "Reconnect GitHub to grant Gist access."
          : tooLarge ? "Reduce the project size before trying again."
          : /changed|409/i.test(failure) ? "Retry to pick up the latest changes."
          : /429/.test(failure) ? "GitHub is limiting requests. Wait a few minutes before retrying."
          : /fetch|network|offline|timeout/i.test(failure) ? "Check your connection and try again."
          : "Try syncing again in a moment.";
        status.textContent = `Your local projects are safe. ${next}`;
        const details = document.createElement("p");
        details.textContent = failure;
        details.style.whiteSpace = "pre-line";
        content.append(details);
        if (reconnect) action("Reconnect GitHub", authorize);
        else if (!tooLarge) action("Retry sync", start);
      }
      busy = false;
      close.disabled = false;
      close.focus();
    }
    if (account) action("Start syncing", start);
    else if (owner()) action("Sync now", start);
    if (!account) action(owner() ? "Reconnect GitHub" : "Connect GitHub", authorize);
    if (!account && owner()) action("Disconnect", async () => {
      dialog.close();
      localStorage.removeItem(ownerKey);
      await refreshGuestProfile();
      problem = "";
      render();
      await api("disconnect", "", "POST").catch(() => alert("Sync stopped. Reconnect to the network to clear the GitHub session."));
    });
    dialog.oncancel = event => { if (busy) event.preventDefault(); };
    closePopupOnBackdrop(dialog, () => { if (!busy) dialog.close(); });
    dialog.onclose = () => {
      dialog.remove();
      if (awaitingConsent) void api("disconnect", "", "POST").catch(cause => alert(String(cause)));
    };
    document.body.append(dialog);
    dialog.showModal();
  }
  button.onclick = () => showStorage();
  window.addEventListener("shadertown:local-change", () => {
    if (!owner()) return;
    clearTimeout(timer);
    timer = window.setTimeout(() => void run(false), 800);
  });
  window.addEventListener("online", () => void run(true));
  window.addEventListener("storage", event => {
    if (event.key === ownerKey || event.key?.startsWith("shadertown:github:profile:")) {
      void refreshGuestProfile();
      render();
    }
  });
  render();
  void run(true);
}
