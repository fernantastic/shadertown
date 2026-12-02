import { logout, type SketchSummary } from "../online";
import defaultShader from "./assets/default/shader.frag?raw";
import defaultTweaks from "./assets/default/tweaks.json";

type Studio = { uri: string; title: string; owned: boolean };
type Member = { did: string; read: boolean; write: boolean };

function element<T extends HTMLElement>(id: string) { return document.getElementById(id) as T; }

async function api<T>(path = "", method = "GET", data?: object): Promise<T> {
  const response = await fetch(`/api/spaces${path}`, {
    method,
    ...(data ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) } : {}),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? response.statusText);
  return result as T;
}

function hookForm(id: string, action: (fields: FormData) => Promise<void>, report: (error: unknown) => void) {
  const form = element<HTMLFormElement>(id);
  form.onsubmit = async event => {
    event.preventDefault();
    const button = form.querySelector("button")!;
    button.disabled = true;
    try {
      await action(new FormData(form));
      form.reset();
    } catch (error) { report(error); } finally { button.disabled = false; }
  };
}

function inviteLink(uri: string) {
  const url = new URL("/spaces", location.origin);
  url.searchParams.set("join", uri);
  return url.href;
}

function inviteUri(input: string) {
  if (input.startsWith("at:space/")) return input;
  const url = new URL(input);
  if (url.origin !== location.origin || url.pathname !== "/spaces" || !url.searchParams.get("join")) {
    throw new Error("Enter a Shadertown invitation link");
  }
  return url.searchParams.get("join")!;
}

export async function initSpaces() {
  const url = new URL(location.href);
  const incoming = url.searchParams.get("join");
  const signin = element<HTMLAnchorElement>("spaces-signin");
  signin.href = `/login?mode=spaces&return=${encodeURIComponent(url.pathname + url.search)}`;
  const status = element("spaces-status");
  const report = (error: unknown) => { status.textContent = error instanceof Error ? error.message : String(error); };
  let did: string;
  try {
    const data = await api<{ user: { did: string; displayName: string } }>("/session");
    did = data.user.did;
    signin.hidden = true;
    element("spaces-account").hidden = false;
    const signout = element<HTMLButtonElement>("spaces-signout");
    signout.hidden = false;
    signout.onclick = () => void logout().then(() => location.reload()).catch(report);
  } catch {
    status.textContent = "Sign in with an AT Protocol account to open your Spaces.";
    return;
  }

  const select = element<HTMLSelectElement>("spaces-select");
  const gallery = element("spaces-sketches");
  let selected = "";
  let generation = 0;
  let newSpaceKey: string | undefined;
  const params = (uri: string, more: Record<string, string> = {}) => new URLSearchParams({ space: uri, ...more }).toString();

  async function members(uri: string, active: number) {
    const list = element("spaces-members");
    list.replaceChildren();
    let cursor = "";
    do {
      const result = await api<{ members: Member[]; cursor?: string }>(`/members?${params(uri, cursor ? { cursor } : {})}`);
      if (active !== generation) return;
      for (const member of result.members) {
        const item = document.createElement("li");
        const identity = document.createElement("span");
        identity.textContent = `${member.did} · ${member.write ? "Read and add shaders" : "Read only"}`;
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = "Remove";
        button.onclick = async () => {
          button.disabled = true;
          try {
            await api("/members", "DELETE", { space: uri, did: member.did });
            item.remove();
          } catch (error) { report(error); button.disabled = false; }
        };
        item.append(identity, button);
        list.append(item);
      }
      cursor = result.cursor ?? "";
    } while (cursor);
  }

  function displaySketch(sketch: SketchSummary) {
    const link = document.createElement("a");
    link.className = "spaces-sketch";
    link.href = `/sketch/${encodeURIComponent(sketch.id)}`;
    if (sketch.thumbnailUrl) {
      const image = document.createElement("img");
      image.src = sketch.thumbnailUrl;
      image.alt = "";
      image.loading = "lazy";
      link.append(image);
    }
    const label = document.createElement("strong");
    label.textContent = sketch.title;
    link.append(label);
    return link;
  }

  async function open(uri: string) {
    const active = ++generation;
    selected = uri;
    const current = element("spaces-current");
    current.hidden = true;
    gallery.replaceChildren();
    element("spaces-owner").hidden = true;
    element("spaces-link-label").hidden = true;
    if (!uri) {
      status.textContent = "Create a Space or open an invitation.";
      return;
    }
    status.textContent = "Opening Space…";
    const info = await api<Studio>(`/info?${params(uri)}`);
    if (active !== generation) return;
    element("spaces-name").textContent = info.title;
    current.hidden = false;
    element("spaces-owner").hidden = !info.owned;
    const ownerList = info.owned ? members(uri, active).catch(report) : Promise.resolve();
    const repos = new Set([did]);
    let cursor = "";
    do {
      const result = await api<{ writers: string[]; cursor?: string }>(`/writers?${params(uri, cursor ? { cursor } : {})}`);
      for (const repo of result.writers) repos.add(repo);
      cursor = result.cursor ?? "";
    } while (cursor && active === generation);
    for (const repo of repos) {
      let next = "";
      do {
        const result = await api<{ sketches: SketchSummary[]; cursor?: string }>(`/sketches?${params(uri, { repo, ...(next ? { cursor: next } : {}) })}`);
        if (active !== generation) return;
        gallery.append(...result.sketches.map(displaySketch));
        next = result.cursor ?? "";
      } while (next);
    }
    await ownerList;
    if (active === generation) status.textContent = gallery.childElementCount ? "" : "No shaders in this Space yet.";
  }

  async function refresh(preferred?: string) {
    const { spaces } = await api<{ spaces: Studio[] }>();
    select.replaceChildren(...spaces.map(space => new Option(space.title, space.uri)));
    if (preferred && spaces.some(space => space.uri === preferred)) select.value = preferred;
    else if (selected && spaces.some(space => space.uri === selected)) select.value = selected;
    await open(select.value);
  }

  select.onchange = () => void open(select.value).catch(report);
  hookForm("spaces-create", async fields => {
    const created = await api<Studio>("", "POST", { title: fields.get("title"), key: newSpaceKey ??= crypto.randomUUID() });
    newSpaceKey = undefined;
    await refresh(created.uri);
  }, report);
  hookForm("spaces-join", async fields => {
    const joined = await api<Studio>("/join", "POST", { space: inviteUri(String(fields.get("link")).trim()) });
    await refresh(joined.uri);
  }, report);
  hookForm("spaces-invite", async fields => {
    const uri = selected;
    const active = generation;
    const invited = await api<{ handle: string }>("/members", "PUT", { space: uri, handle: fields.get("handle") });
    if (active !== generation) return;
    element("spaces-link-label").hidden = false;
    element<HTMLInputElement>("spaces-link").value = inviteLink(uri);
    await members(uri, active);
    status.textContent = `Invited @${invited.handle}. Share the invitation link with them.`;
  }, report);
  const create = element<HTMLButtonElement>("spaces-new");
  create.onclick = async () => {
    const space = selected;
    create.disabled = true;
    try {
      const { sketch } = await api<{ sketch: SketchSummary }>("/sketches", "POST", {
        space, title: "Untitled Shader", shader: defaultShader, tweaks: defaultTweaks,
      });
      location.assign(`/sketch/${encodeURIComponent(sketch.id)}`);
    } catch (error) { report(error); create.disabled = false; }
  };

  void api<{ sketches: { id: string }[] }>("/import").then(({ sketches }) => {
    if (!sketches.length) return;
    const button = element<HTMLButtonElement>("spaces-import");
    button.hidden = false;
    button.onclick = async () => {
      button.disabled = true;
      let space: string | undefined;
      try {
        for (let index = 0; index < sketches.length; index += 1) {
          status.textContent = `Copying shader ${index + 1} of ${sketches.length}…`;
          let cursor: string | undefined;
          do {
            const result = await api<{ done: boolean; cursor?: string; space?: string }>("/import", "POST", { id: sketches[index].id, cursor });
            space = result.space ?? space;
            cursor = result.done ? undefined : result.cursor;
          } while (cursor);
        }
        await refresh(space);
        status.textContent = "Your legacy shaders were copied to your private import Space.";
      } catch (error) { report(error); } finally { button.disabled = false; }
    };
  }).catch(() => {});

  try {
    if (incoming) {
      try {
        const joined = await api<Studio>("/join", "POST", { space: asIncoming(incoming) });
        url.searchParams.delete("join");
        history.replaceState(null, "", url);
        await refresh(joined.uri);
        return;
      } catch (error) {
        await refresh();
        report(error);
        return;
      }
    }
    await refresh();
  } catch (error) { report(error); }
}

function asIncoming(uri: string) {
  if (!uri.startsWith("at:space/")) throw new Error("Invalid invitation");
  return uri;
}
