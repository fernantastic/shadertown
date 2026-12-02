import { setupSpaceMedia } from "./spaceMedia";
import { setupSpaceGroups } from "./spaceGroups";
import { logout, type OnlineUser } from "../online";
import { initBrowseSides } from "./browseSides";
import { closePopupOnBackdrop, confirmPopup } from "./popup";
import { chooseStudio, resolveStudio, selectedStudioTitle, showStudioTitle, studioApi as api, studioPages, studioQuery, type Studio } from "./studioNavigation";

type Member = { did: string; handle?: string | null; read: boolean; write: boolean };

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

function addMemberRow(list: HTMLElement, label: string, detail: string) {
  const item = document.createElement("tr");
  item.className = "showcase-queue-row spaces-member";
  const identity = item.insertCell();
  const name = document.createElement("strong");
  name.textContent = label;
  const subtitle = document.createElement("small");
  subtitle.textContent = detail;
  identity.append(name, subtitle);
  const role = item.insertCell();
  const controls = item.insertCell();
  list.append(item);
  return { item, role, controls };
}

export async function initSpaces() {
  initBrowseSides();
  const url = new URL(location.href);
  const incoming = url.searchParams.get("join");
  const signin = element<HTMLAnchorElement>("spaces-signin");
  signin.href = `/login?mode=spaces&return=${encodeURIComponent(url.pathname + url.search)}`;
  const status = element("spaces-status");
  const report = (error: unknown) => { status.textContent = message(error); };
  type SpaceUser = Pick<OnlineUser, "displayName" | "role"> & { did: string };
  let user: SpaceUser;
  try {
    ({ user } = await api<{ user: SpaceUser }>("/session"));
  } catch {
    signin.hidden = false;
    element("spaces-account").hidden = true;
    status.textContent = "Log in with your Atmosphere account to open your Spaces.";
    return;
  }

  element("header-space").hidden = false;
  element("header-signin-name").textContent = user.displayName;
  const signout = element<HTMLButtonElement>("spaces-signout");
  signout.hidden = false;
  signout.onclick = () => void logout().then(() => location.reload()).catch(report);

  const heading = element("spaces-name");
  const cachedTitle = !incoming && selectedStudioTitle(user.did);
  if (cachedTitle) {
    heading.textContent = cachedTitle;
    showStudioTitle(cachedTitle);
  }
  const current = element("spaces-current");
  const list = element("spaces-members");
  const create = element<HTMLButtonElement>("spaces-create-open");
  const switchSpace = element<HTMLButtonElement>("spaces-switch-open");
  const placeholders = Array.from(list.children);
  const invite = element<HTMLButtonElement>("spaces-invite-open");
  const choices = element("spaces-choices");
  let spaces: Studio[] = [];
  let selected: Studio | undefined;
  let generation = 0;
  let newSpaceKey: string | undefined;
  const showGroups = setupSpaceGroups(user.did);
  const showMedia = setupSpaceMedia();
  function handleKey(space: Studio, did: string) {
    return `shadertown-invite:${user.did}:${space.uri}:${did}`;
  }
  function cachedHandle(space: Studio, did: string) {
    try { return localStorage.getItem(handleKey(space, did)); } catch { return null; }
  }

  for (const name of ["switch", "create", "invite"]) {
    const popup = element<HTMLDialogElement>(`spaces-${name}-popup`);
    popup.querySelector<HTMLButtonElement>("[data-close]")!.onclick = () => popup.close();
    closePopupOnBackdrop(popup);
  }

  function showInvited(space: Studio, member: Member) {
    const handle = member.handle ?? cachedHandle(space, member.did);
    const label = handle ? `@${handle}` : "Handle unavailable";
    const { item, role, controls } = addMemberRow(list, label, "Invited");
    item.dataset.did = member.did;
    const select = document.createElement("select");
    select.setAttribute("aria-label", `Role for ${label}`);
    select.add(new Option("Editor", "editor"));
    select.add(new Option("Viewer", "viewer"));
    select.value = member.write ? "editor" : "viewer";
    select.onchange = async () => {
      select.disabled = true;
      remove.disabled = true;
      try {
        const updated = await api<Member>("/members", "PATCH", { space: space.uri, did: member.did, role: select.value });
        member.write = updated.write;
      } catch (error) {
        report(error);
      } finally {
        select.value = member.write ? "editor" : "viewer";
        select.disabled = false;
        remove.disabled = false;
      }
    };
    role.append(select);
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
    remove.setAttribute("aria-label", `Remove ${label}`);
    remove.onclick = async () => {
      if (!await confirmPopup("Remove user?", `Remove ${label} from ${space.title}?`, "Remove user")) return;
      remove.disabled = true;
      select.disabled = true;
      try {
        await api("/members", "DELETE", { space: space.uri, did: member.did });
        item.remove();
        try { localStorage.removeItem(handleKey(space, member.did)); } catch {}
      } catch (error) {
        report(error);
        remove.disabled = false;
        select.disabled = false;
      }
    };
    actions.append(copy, remove);
    controls.append(actions);
    return item;
  }

  async function members(space: Studio, active: number) {
    const self = addMemberRow(list, user.displayName, "You");
    list.prepend(self.item);
    self.role.textContent = space.owned ? (user.role === "admin" ? "Owner · Admin" : "Owner") : "Member";
    if (space.owned) {
      await studioPages(async cursor => {
        const page = await api<{ members: Member[]; cursor?: string }>(
          `/members?${studioQuery(space.uri, cursor ? { cursor } : {})}`
        );
        if (active !== generation) return { items: [] };
        for (const placeholder of placeholders) placeholder.remove();
        for (const member of page.members) if (member.did !== user.did) showInvited(space, member);
        return { items: [], cursor: page.cursor };
      });
    }
    if (active === generation) for (const placeholder of placeholders) placeholder.remove();
  }

  async function open(space?: Studio) {
    const active = ++generation;
    selected = space;
    showGroups(space);
    showMedia(space);
    list.replaceChildren(...placeholders);
    list.setAttribute("aria-busy", "true");
    heading.textContent = space?.title ?? "Your Spaces";
    current.hidden = !space;
    invite.hidden = !!space && !space.owned;
    invite.disabled = true;
    status.textContent = space ? "" : "Create a Space or open an invitation to get started.";
    if (!space) {
      list.replaceChildren();
      list.removeAttribute("aria-busy");
      return;
    }
    chooseStudio(user.did, space);
    const updateTitle = api<Studio>(`/info?${studioQuery(space.uri)}`).then(details => {
      if (active !== generation) return;
      selected = details;
      heading.textContent = details.title;
      chooseStudio(user.did, details);
    });
    try {
      await Promise.all([members(space, active), updateTitle]);
      if (active === generation) invite.disabled = !space.owned;
    } catch (error) {
      if (active === generation) {
        for (const placeholder of placeholders) placeholder.remove();
        report(error);
      }
    } finally {
      if (active === generation) list.removeAttribute("aria-busy");
    }
  }

  async function refresh(preferred?: string) {
    ({ spaces } = await api<{ spaces: Studio[] }>());
    switchSpace.disabled = false;
    await open(resolveStudio(spaces, user.did, preferred));
  }

  create.disabled = false;
  create.onclick = () => openPopup("create");
  invite.onclick = () => openPopup("invite");
  switchSpace.onclick = () => {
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
    const invited = await api<Member & { handle: string }>("/members", "PUT", {
      space: space.uri, handle: fields.get("handle"), role: fields.get("role"),
    });
    try { localStorage.setItem(handleKey(space, invited.did), invited.handle); } catch {}
    if (active !== generation) return;
    list.querySelector(`[data-did="${CSS.escape(invited.did)}"]`)?.remove();
    showInvited(space, invited).scrollIntoView({ block: "nearest" });
    status.textContent = `Invited @${invited.handle}. Copy the invite link to share it.`;
  });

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
  } catch (error) {
    list.replaceChildren();
    list.removeAttribute("aria-busy");
    report(error);
  }
}
