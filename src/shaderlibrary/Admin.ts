import { applyStudioHeader, studioApi, studioPages, studioQuery, type Studio } from "./studioNavigation";
import * as Online from "../online";
import defaultShaderSource from "./assets/default/shader.frag?raw";
import defaultTweaks from "./assets/default/tweaks.json";

async function requireUser(): Promise<Online.OnlineUser> {
  const existing = await Online.me(false).catch(() => null);
  if (existing) return existing;
  window.location.replace(`/login?return=${encodeURIComponent(window.location.pathname + window.location.search)}`);
  return new Promise(() => {});
}

let sections: Online.SectionRecord[] = [];
let categories: Array<{ id: string; originalId: string; name: string }> = [];
let classNames: string[] = [];
let classroom: Studio | undefined;
let account: Online.OnlineUser;

function fillForm(user?: Online.AdminUserRecord): void {
  const form = document.getElementById("admin-form") as HTMLFormElement;
  const role = document.getElementById("admin-role") as HTMLSelectElement;
  const select = document.getElementById("admin-section") as HTMLSelectElement;
  form.hidden = false;
  (document.getElementById("admin-user-id") as HTMLInputElement).value = user?.id ?? "";
  (document.getElementById("admin-display-name") as HTMLInputElement).value = user?.display_name ?? "";
  const handle = document.querySelector<HTMLInputElement>("#admin-username")!;
  handle.value = user?.username ?? "";
  handle.readOnly = !!user;
  handle.placeholder = user ? "" : "Handle or DID";
  handle.required = !user;
  const name = document.querySelector<HTMLInputElement>("#admin-display-name")!;
  name.required = !!user;
  role.value = user?.assigned_role ?? "student";
  role.disabled = user?.id === account.did;
  document.getElementById("admin-delete")!.hidden = !user || user.id === account.did;
  select.replaceChildren(new Option(classroom ? "All sections" : "No section", ""));
  const classSelect = document.getElementById("admin-class") as HTMLSelectElement;
  classSelect.replaceChildren(new Option("No class", ""), ...classNames.map((value) => new Option(value, value)));
  classSelect.value = user?.class ?? "";
  for (const section of sections) {
    const option = document.createElement("option");
    option.value = section.id;
    option.textContent = section.name;
    select.appendChild(option);
  }
  select.value = user?.section_id ?? "";
  const syncSection = () => {
    const isStudent = role.value === "student";
    select.disabled = !classroom && !isStudent;
  };
  role.onchange = syncSection;
  syncSection();
}

async function loadUsers(initialContext?: Online.ClassroomContext): Promise<void> {
  const list = document.getElementById("admin-users")!;
  list.textContent = "Loading…";
  const space = classroom?.uri;
  const data = space ? await (async () => {
    const [context, members] = await Promise.all([
      initialContext ?? Online.classroomContext(space),
      studioPages(async cursor => {
        const response = await studioApi<{ members: Array<Online.OnlineUser & { createdAt: string }>; cursor?: string }>(
          `/members?${studioQuery(space, { classroom: "1", ...(cursor ? { cursor } : {}) })}`);
        return { items: response.members, cursor: response.cursor };
      }),
    ]);
    const users: Online.AdminUserRecord[] = members.map(member => ({
      id: member.did!, username: member.username, display_name: member.displayName, role: member.role, assigned_role: member.role,
      section_id: member.sectionId, section_name: member.sectionName, class: member.className, created_at: member.createdAt,
    }));
    return { ...context, users, categories: context.categories.map(category => ({ name: category.id, description: category.name })) };
  })() : await Online.adminData();
  sections = data.sections;
  categories = data.categories.map((category) => ({ id: category.name, originalId: category.name, name: category.description }));
  classNames = data.classes;
  renderCategories();
  renderClasses();
  void renderRooms().catch(cause => {
    document.getElementById("admin-room-status")!.textContent = cause instanceof Error ? cause.message : String(cause);
  });
  list.replaceChildren();
  for (const user of data.users) {
    const row = document.createElement("div");
    row.className = "admin-user-row";
    const name = document.createElement("strong");
    name.textContent = user.display_name;
    const username = document.createElement("span");
    username.textContent = user.username;
    const section = document.createElement("span");
    section.textContent = `${user.role} · ${user.section_name ?? "All Sections"} · ${user.class || "No class"}`;
    const edit = document.createElement("button");
    edit.type = "button";
    edit.textContent = "Edit";
    edit.addEventListener("click", () => fillForm(user));
    row.append(name, username, section, edit);
    list.appendChild(row);
  }
}

async function createPartySketch(): Promise<void> {
  const status = document.getElementById("admin-room-status")!;
  status.textContent = "Creating…";
  try {
    const id = crypto.randomUUID();
    const sketch = await Online.createSketch({
      id,
      title: id,
      shader: defaultShaderSource,
      tweaks: defaultTweaks,
      ...(classroom ? { purpose: "party" as const } : {}),
      editableBy: "everyone",
      visibility: "professor",
    });
    window.location.href = `/sketch/${encodeURIComponent(sketch.shortId ?? sketch.id)}`;
  } catch (cause) {
    status.textContent = cause instanceof Error ? cause.message : String(cause);
  }
}

async function renderRooms(): Promise<void> {
  const roomList = document.getElementById("admin-room-list")!;
  const status = document.getElementById("admin-room-status")!;
  const rooms = await Online.listRooms();
  roomList.replaceChildren();
  for (const room of rooms) {
    const row = document.createElement("div");
    row.className = "admin-room-row";
    const name = document.createElement("strong");
    name.textContent = room.title;
    const detail = document.createElement("span");
    detail.textContent = room.visibility === "class" ? room.sectionName ?? "Class" : room.visibility;
    const open = document.createElement("button");
    open.type = "button";
    open.textContent = "Open";
    open.onclick = () => window.location.assign(`/sketch/${encodeURIComponent(room.shortId ?? room.id)}`);
    row.append(name, detail, open);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Delete";
    remove.onclick = async () => {
      if (!room.room || !window.confirm(`Delete ${room.title}? This cannot be undone.`)) return;
      try {
        await Online.deleteRoom(room.room.id);
        await renderRooms();
      } catch (cause) {
        status.textContent = cause instanceof Error ? cause.message : String(cause);
      }
    };
    row.appendChild(remove);
    roomList.appendChild(row);
  }
  status.textContent = "";
}

function renderCategories(): void {
  const list = document.getElementById("admin-category-list")!;
  list.replaceChildren();
  categories.forEach((category, index) => {
    const row = document.createElement("div");
    row.className = "admin-category-row";
    const id = document.createElement("input");
    id.value = category.id;
    id.placeholder = "Category ID";
    id.setAttribute("aria-label", "Category ID");
    id.oninput = () => { category.id = id.value; };
    const name = document.createElement("input");
    name.value = category.name;
    name.placeholder = "Display name";
    name.setAttribute("aria-label", "Category display name");
    name.oninput = () => { category.name = name.value; };
    const up = document.createElement("button");
    up.type = "button";
    up.textContent = "↑";
    up.disabled = index === 0;
    up.onclick = () => { [categories[index - 1], categories[index]] = [categories[index], categories[index - 1]]; renderCategories(); };
    const down = document.createElement("button");
    down.type = "button";
    down.textContent = "↓";
    down.disabled = index === categories.length - 1;
    down.onclick = () => { [categories[index + 1], categories[index]] = [categories[index], categories[index + 1]]; renderCategories(); };
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Delete";
    remove.onclick = () => { categories.splice(index, 1); renderCategories(); };
    row.append(id, name, up, down, remove);
    list.appendChild(row);
  });
}

function renderClasses(): void {
  const list = document.getElementById("admin-class-list")!;
  list.replaceChildren();
  classNames.forEach((value, index) => {
    const row = document.createElement("div");
    row.className = "admin-category-row";
    const label = document.createElement("strong");
    label.textContent = value;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Delete";
    remove.onclick = () => { classNames.splice(index, 1); renderClasses(); };
    row.append(label, remove);
    list.appendChild(row);
  });
}

export async function initAdmin(): Promise<void> {
  let user = await requireUser();
  let initialContext: Online.ClassroomContext | undefined;
  if (user.studio && user.did) {
    try {
      const context = await Online.selectedClassroom(user.did, new URLSearchParams(location.search).get("space"));
      if (!context) {
        location.replace("/spaces");
        return;
      }
      initialContext = context;
      user = context.user;
      classroom = context.studio;
    } catch (cause) {
      document.getElementById("admin-users")!.textContent = cause instanceof Error ? cause.message : String(cause);
      return;
    }
    applyStudioHeader(user, classroom);
  }
  account = user;
  if (user.role !== "admin" || user.studio && !user.spaceOwner) {
    window.location.href = "/browse";
    return;
  }
  document.getElementById("header-signin-name")!.textContent = user.displayName;
  document.getElementById("header-admin")!.hidden = true;
  document.getElementById("header-library")!.hidden = false;
  const invite = document.getElementById("admin-invite")!;
  invite.hidden = !classroom;
  invite.addEventListener("click", () => fillForm());
  document.getElementById("admin-room-new")!.addEventListener("click", () => void createPartySketch());
  document.getElementById("admin-categories-save")!.addEventListener("click", async () => {
    const status = document.getElementById("admin-categories-status")!;
    status.textContent = "Saving…";
    try {
      const saved = await Online.updateCategoryOrder(categories.map((category) => ({ ...category, id: category.id.trim(), name: category.name.trim() })));
      categories = saved.map((category) => ({ ...category, originalId: category.id }));
      renderCategories();
      status.textContent = "Saved";
    } catch (cause) {
      status.textContent = cause instanceof Error ? cause.message : String(cause);
    }
  });
  document.getElementById("admin-category-add-button")!.addEventListener("click", () => {
    const input = document.getElementById("admin-category-new") as HTMLInputElement;
    const id = input.value.trim();
    if (!id || categories.some((category) => category.id === id)) return;
    categories.push({ id, originalId: "", name: id });
    input.value = "";
    renderCategories();
  });
  document.getElementById("admin-classes-save")!.addEventListener("click", async () => {
    const status = document.getElementById("admin-classes-status")!;
    const button = document.getElementById("admin-classes-save") as HTMLButtonElement;
    button.disabled = true;
    button.textContent = "Saving...";
    status.textContent = "Saving…";
    try {
      classNames = await Online.updateClassOrder(classNames);
      status.textContent = "Saved";
      button.textContent = "Saved";
      window.setTimeout(() => { button.textContent = "Save classes"; button.disabled = false; }, 1500);
    } catch (cause) {
      status.textContent = cause instanceof Error ? cause.message : String(cause);
      button.textContent = "Save classes";
      button.disabled = false;
    }
  });
  document.getElementById("admin-class-add-button")!.addEventListener("click", () => {
    const input = document.getElementById("admin-class-new") as HTMLInputElement;
    const name = input.value.trim();
    if (!name || classNames.includes(name)) return;
    classNames.push(name);
    input.value = "";
    renderClasses();
  });
  const form = document.getElementById("admin-form") as HTMLFormElement;
  const error = document.getElementById("admin-error")!;
  document.getElementById("admin-cancel")!.addEventListener("click", () => {
    form.hidden = true;
    error.textContent = "";
  });
  document.getElementById("admin-delete")!.addEventListener("click", async () => {
    const id = (document.getElementById("admin-user-id") as HTMLInputElement).value;
    const name = (document.getElementById("admin-display-name") as HTMLInputElement).value;
    if (!id || !window.confirm(`Delete ${name}? This cannot be undone.`)) return;
    try {
      if (classroom) await studioApi(`/members?${studioQuery(classroom.uri)}`, "DELETE", { did: id });
      else await Online.deleteStudent(id);
      form.hidden = true;
      error.textContent = "";
      await loadUsers();
    } catch (cause) {
      error.textContent = cause instanceof Error ? cause.message : String(cause);
    }
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    error.textContent = "Saving…";
    const id = (document.getElementById("admin-user-id") as HTMLInputElement).value;
    const input = {
      displayName: (document.getElementById("admin-display-name") as HTMLInputElement).value.trim(),
      role: (document.getElementById("admin-role") as HTMLSelectElement).value as Online.OnlineUser["role"],
      sectionId: (document.getElementById("admin-section") as HTMLSelectElement).value || null,
      className: (document.getElementById("admin-class") as HTMLSelectElement).value,
    };
    try {
      if (classroom) {
        const handle = document.querySelector<HTMLInputElement>("#admin-username")!.value;
        await studioApi(`/members?${studioQuery(classroom.uri)}`, id ? "PATCH" : "PUT", {
          did: id, handle, classroomRole: input.role, sectionId: input.sectionId, className: input.className,
          ...(input.displayName ? { displayName: input.displayName } : {}),
        });
      } else await Online.updateStudent(id, input);
      form.hidden = true;
      error.textContent = "";
      await loadUsers();
    } catch (cause) {
      error.textContent = cause instanceof Error ? cause.message : String(cause);
    }
  });
  try {
    await loadUsers(initialContext);
    document.querySelectorAll<HTMLElement>("#admin-rooms, #admin-categories, #admin-classes").forEach(section => { section.inert = false; });
  } catch (cause) {
    document.getElementById("admin-users")!.textContent = cause instanceof Error ? cause.message : String(cause);
  }
}
