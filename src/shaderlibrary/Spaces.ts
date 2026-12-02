import { logout, type SketchSummary } from "../online";
import defaultShader from "./assets/default/shader.frag?raw";
import defaultTweaks from "./assets/default/tweaks.json";
import { closePopupOnBackdrop } from "./popup";
import { chooseStudio, resolveStudio, studioApi as api, studioPages, studioQuery, type Studio } from "./studioNavigation";

type Member = { did: string; read: boolean; write: boolean };

function element<T extends HTMLElement>(id: string) { return document.getElementById(id) as T; }
function message(error: unknown) { return error instanceof Error ? error.message : String(error); }

function hookForm(id: string, action: (fields: FormData) => Promise<void>) {
  const form = element<HTMLFormElement>(id);
  const popup = form.closest("dialog")!;
  const status = popup.querySelector<HTMLElement>('[role="status"]')!;
  const button = form.querySelector("button")!;
  form.onsubmit = async event => {
    event.preventDefault();
    button.disabled = true;
    status.textContent = "";
    try {
      await action(new FormData(form));
      form.reset();
      popup.close();
    } catch (error) {
      status.textContent = message(error);
    } finally {
      button.disabled = false;
    }
  };
}

function inviteLink(uri: string) {
  const url = new URL("/spaces", location.origin);
  url.searchParams.set("join", uri);
  return url.href;
}

function inviteUri(input: string) {
  if (input.startsWith("at:space/")) return input;
  const url = URL.canParse(input) ? new URL(input) : null;
  const uri = url?.searchParams.get("join");
  if (url?.origin !== location.origin || url.pathname !== "/spaces" || !uri?.startsWith("at:space/")) {
    throw new Error("Enter a Shadertown invitation link");
  }
  return uri;
}

function openPopup(name: string) {
  const popup = element<HTMLDialogElement>(`spaces-${name}-popup`);
  popup.querySelector('[role="status"]')!.textContent = "";
  popup.showModal();
}

function addMemberRow(list: HTMLElement, label: string, subtitle: string) {
  const item = document.createElement("li");
  item.className = "showcase-queue-row spaces-member";
  const identity = document.createElement("div");
  const name = document.createElement("strong");
  name.textContent = label;
  const detail = document.createElement("small");
  detail.textContent = subtitle;
  identity.append(name, detail);
  item.append(identity);
  list.append(item);
  return item;
}

export async function initSpaces() {
  const url = new URL(location.href);
  const incoming = url.searchParams.get("join");
  const signin = element<HTMLAnchorElement>("spaces-signin");
  signin.href = `/login?mode=spaces&return=${encodeURIComponent(url.pathname + url.search)}`;
  const status = element("spaces-status");
  const report = (error: unknown) => { status.textContent = message(error); };
  type SpaceUser = { did: string; displayName: string };
  let user: SpaceUser;
  try {
    ({ user } = await api<{ user: SpaceUser }>("/session"));
  } catch {
    signin.hidden = false;
    status.textContent = "Log in with your Atmosphere account to open your Spaces.";
    return;
  }

  element("spaces-account").hidden = false;
  element("header-signin-name").textContent = user.displayName;
  const signout = element<HTMLButtonElement>("spaces-signout");
  signout.hidden = false;
  signout.onclick = () => void logout().then(() => location.reload()).catch(report);

  const heading = element("spaces-name");
  const current = element("spaces-current");
  const list = element("spaces-members");
  const create = element<HTMLButtonElement>("spaces-new");
  const invite = element<HTMLButtonElement>("spaces-invite-open");
  const choices = element("spaces-choices");
  let spaces: Studio[] = [];
  let selected: Studio | undefined;
  let generation = 0;
  let newSpaceKey: string | undefined;
  const handles = new Map<string, string>();

  for (const name of ["switch", "create", "invite"]) {
    const popup = element<HTMLDialogElement>(`spaces-${name}-popup`);
    popup.querySelector<HTMLButtonElement>("[data-close]")!.onclick = () => popup.close();
    closePopupOnBackdrop(popup);
  }

  function showInvited(space: Studio, member: Member) {
    const key = `shadertown-invite:${user.did}:${space.uri}:${member.did}`;
    let handle = handles.get(key);
    try { handle ??= localStorage.getItem(key) ?? undefined; } catch {}
    const access = member.write ? "Can add shaders" : "Read only";
    const item = addMemberRow(list, handle ? `@${handle}` : member.did, `Invited · ${access}`);
    item.dataset.did = member.did;
    const actions = document.createElement("div");
    actions.className = "spaces-member-actions";
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "squarebutton";
    copy.textContent = "Copy invite link";
    copy.onclick = async () => {
      const link = inviteLink(space.uri);
      try {
        await navigator.clipboard.writeText(link);
        copy.textContent = "Copied";
      } catch {
        let field = actions.querySelector("input");
        if (!field) {
          field = document.createElement("input");
          field.readOnly = true;
          field.value = link;
          field.setAttribute("aria-label", "Invitation link");
          actions.append(field);
        }
        field.select();
      }
    };
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "squarebutton";
    remove.textContent = "Remove";
    remove.onclick = async () => {
      remove.disabled = true;
      try {
        await api("/members", "DELETE", { space: space.uri, did: member.did });
        item.remove();
      } catch (error) {
        report(error);
        remove.disabled = false;
      }
    };
    actions.append(copy, remove);
    item.append(actions);
    return item;
  }

  async function members(space: Studio, active: number) {
    const entries = space.owned ? await studioPages(async cursor => {
      const page = await api<{ members: Member[]; cursor?: string }>(
        `/members?${studioQuery(space.uri, cursor ? { cursor } : {})}`
      );
      return { items: page.members, cursor: page.cursor };
    }) : [];
    if (active !== generation) return;
    list.replaceChildren();
    addMemberRow(list, user.displayName || user.did, space.owned ? "Owner · You" : "Member · You");
    for (const member of entries) if (member.did !== user.did) showInvited(space, member);
  }

  async function open(space?: Studio) {
    const active = ++generation;
    selected = space;
    list.replaceChildren();
    heading.textContent = space?.title ?? "Your Spaces";
    current.hidden = !space;
    create.hidden = !space;
    invite.hidden = !space?.owned;
    status.textContent = space ? "" : "Create a Space or open an invitation to get started.";
    if (!space) {
      const header = element("header-space");
      header.hidden = false;
      return;
    }
    chooseStudio(user.did, space);
    const details = await api<Studio>(`/info?${studioQuery(space.uri)}`);
    if (active !== generation) return;
    selected = details;
    heading.textContent = details.title;
    chooseStudio(user.did, details);
    await members(details, active);
  }

  async function refresh(preferred?: string) {
    ({ spaces } = await api<{ spaces: Studio[] }>());
    await open(resolveStudio(spaces, user.did, preferred));
  }

  element("spaces-create-open").onclick = () => openPopup("create");
  invite.onclick = () => openPopup("invite");
  element("spaces-switch-open").onclick = () => {
    choices.replaceChildren();
    for (const space of spaces) {
      const row = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = space.title;
      if (space.uri === selected?.uri) {
        button.setAttribute("aria-current", "true");
        button.disabled = true;
      }
      button.onclick = () => {
        element<HTMLDialogElement>("spaces-switch-popup").close();
        void open(space).catch(report);
      };
      row.append(button);
      choices.append(row);
    }
    openPopup("switch");
  };
  hookForm("spaces-create", async fields => {
    const created = await api<Studio>("", "POST", { title: fields.get("title"), key: newSpaceKey ??= crypto.randomUUID() });
    newSpaceKey = undefined;
    await refresh(created.uri);
  });
  hookForm("spaces-join", async fields => {
    const joined = await api<Studio>("/join", "POST", { space: inviteUri(String(fields.get("link")).trim()) });
    await refresh(joined.uri);
  });
  hookForm("spaces-invite", async fields => {
    const space = selected;
    if (!space?.owned) return;
    const active = generation;
    const invited = await api<{ handle: string; did: string }>("/members", "PUT", { space: space.uri, handle: fields.get("handle") });
    const key = `shadertown-invite:${user.did}:${space.uri}:${invited.did}`;
    handles.set(key, invited.handle);
    try { localStorage.setItem(key, invited.handle); } catch {}
    if (active !== generation) return;
    try {
      await members(space, active);
    } catch (error) {
      if (active !== generation) return;
      list.querySelector(`[data-did="${CSS.escape(invited.did)}"]`)?.remove();
      showInvited(space, { did: invited.did, read: true, write: true }).scrollIntoView({ block: "nearest" });
      report(error);
      return;
    }
    if (active === generation) {
      const row = list.querySelector(`[data-did="${CSS.escape(invited.did)}"]`);
      row?.scrollIntoView({ block: "nearest" });
      status.textContent = `Invited @${invited.handle}. Copy the invite link to share it.`;
    }
  });
  create.onclick = async () => {
    if (!selected) return;
    create.disabled = true;
    try {
      const { sketch } = await api<{ sketch: SketchSummary }>("/sketches", "POST", {
        space: selected.uri, title: "Untitled Shader", shader: defaultShader, tweaks: defaultTweaks,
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
        const joined = await api<Studio>("/join", "POST", { space: inviteUri(incoming) });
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
