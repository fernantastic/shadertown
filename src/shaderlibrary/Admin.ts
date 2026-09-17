import * as Online from "../online";
import defaultShaderSource from "./assets/default/shader.frag?raw";
import defaultTweaks from "./assets/default/tweaks.json";

async function requireUser(): Promise<Online.OnlineUser> {
  const existing = await Online.me().catch(() => null);
  const scrim = document.getElementById("account-scrim")!;
  if (existing) {
    return existing;
  }
  window.location.replace(`/login?return=${encodeURIComponent(window.location.pathname + window.location.search)}`);
  return new Promise(() => {});
  const form = document.getElementById("account-form") as HTMLFormElement;
  const error = document.getElementById("account-error")!;
  scrim.hidden = false;
  return new Promise((resolve) => {
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      error.textContent = "Signing in…";
      try {
        const user = await Online.login(
          (document.getElementById("account-username") as HTMLInputElement).value,
          (document.getElementById("account-password") as HTMLInputElement).value,
        );
        error.textContent = "";
        scrim.hidden = true;
        resolve(user);
      } catch (cause) {
        error.textContent = cause instanceof Error ? cause.message : String(cause);
      }
    });
  });
}

let sections: Online.SectionRecord[] = [];
let categoryNames: string[] = [];
let categoryDescriptions: Record<string, string> = {};
let classNames: string[] = [];

function fillForm(user?: Online.AdminUserRecord): void {
  const form = document.getElementById("admin-form") as HTMLFormElement;
  const deleteButton = document.getElementById("admin-delete") as HTMLButtonElement;
  const password = document.getElementById("admin-password") as HTMLInputElement;
  const role = document.getElementById("admin-role") as HTMLSelectElement;
  const select = document.getElementById("admin-section") as HTMLSelectElement;
  form.hidden = false;
  deleteButton.hidden = !user;
  (document.getElementById("admin-user-id") as HTMLInputElement).value = user?.id ?? "";
  (document.getElementById("admin-display-name") as HTMLInputElement).value = user?.display_name ?? "";
  (document.getElementById("admin-username") as HTMLInputElement).value = user?.username ?? "";
  role.value = user?.role ?? "student";
  password.value = "";
  password.required = !user;
  select.replaceChildren();
  const classSelect = document.getElementById("admin-class") as HTMLSelectElement;
  classSelect.replaceChildren(new Option("No class", ""), ...classNames.map((value) => new Option(value, value)));
  classSelect.value = user?.class ?? "";
  for (const section of sections) {
    const option = document.createElement("option");
    option.value = section.id;
    option.textContent = section.name;
    option.selected = section.id === user?.section_id;
    select.appendChild(option);
  }
  const syncSection = () => {
    const isStudent = role.value === "student";
    select.disabled = !isStudent;
    select.required = isStudent;
  };
  role.onchange = syncSection;
  syncSection();
}

async function loadUsers(): Promise<void> {
  const list = document.getElementById("admin-users")!;
  list.textContent = "Loading…";
  const data = await Online.adminData();
  sections = data.sections;
  categoryNames = data.categories.map((category) => category.name);
  categoryDescriptions = Object.fromEntries(data.categories.map((category) => [category.name, category.description]));
  classNames = data.classes;
  renderCategories();
  renderClasses();
  await renderRooms();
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
      editableBy: "everyone",
    });
    window.location.href = `/sketch/${encodeURIComponent(sketch.id)}`;
  } catch (cause) {
    status.textContent = cause instanceof Error ? cause.message : String(cause);
  }
}

async function copyInvite(roomId: string, button: HTMLButtonElement): Promise<void> {
  try {
    const token = await Online.newRoomInvite(roomId);
    const url = `${window.location.origin}/browse#join=${encodeURIComponent(roomId)}.${encodeURIComponent(token)}`;
    await navigator.clipboard.writeText(url);
    button.textContent = "Copied";
    window.setTimeout(() => { button.textContent = "New invite link"; }, 1800);
  } catch (cause) {
    document.getElementById("admin-room-status")!.textContent = cause instanceof Error ? cause.message : String(cause);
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
    detail.textContent = `${room.sectionName ?? "All sections"} · ${room.room?.memberCount ?? 0} members`;
    const open = document.createElement("button");
    open.type = "button";
    open.textContent = "Open";
    open.onclick = () => window.location.assign(`/sketch/${encodeURIComponent(room.id)}`);
    row.append(name, detail, open);
    if (room.room?.canInvite) {
      const invite = document.createElement("button");
      invite.type = "button";
      invite.textContent = "New invite link";
      invite.onclick = () => void copyInvite(room.room!.id, invite);
      row.appendChild(invite);
    }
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
  categoryNames.forEach((category, index) => {
    const row = document.createElement("div");
    row.className = "admin-category-row";
    const label = document.createElement("strong");
    label.textContent = categoryDescriptions[category] || category;
    const up = document.createElement("button");
    up.type = "button";
    up.textContent = "↑";
    up.disabled = index === 0;
    up.onclick = () => { [categoryNames[index - 1], categoryNames[index]] = [categoryNames[index], categoryNames[index - 1]]; renderCategories(); };
    const down = document.createElement("button");
    down.type = "button";
    down.textContent = "↓";
    down.disabled = index === categoryNames.length - 1;
    down.onclick = () => { [categoryNames[index + 1], categoryNames[index]] = [categoryNames[index], categoryNames[index + 1]]; renderCategories(); };
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Delete";
    remove.onclick = () => { categoryNames.splice(index, 1); renderCategories(); };
    row.append(label, up, down, remove);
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
  const user = await requireUser();
  if (user.role !== "admin") {
    window.location.href = "/browse";
    return;
  }
  document.getElementById("header-signin-name")!.textContent = user.displayName;
  document.getElementById("header-signin")!.onclick = () => { window.location.href = "/user"; };
  document.getElementById("header-help")?.addEventListener("click", () => { document.getElementById("help-panel")!.hidden = false; });
  document.getElementById("help-close")?.addEventListener("click", () => { document.getElementById("help-panel")!.hidden = true; });
  document.getElementById("header-menu")!.addEventListener("click", () => { window.location.href = "/browse"; });
  document.getElementById("header-browse")!.addEventListener("click", () => { window.location.href = "/browse"; });
  document.getElementById("header-new")!.addEventListener("click", () => { window.location.href = "/browse"; });
  document.getElementById("header-admin")!.hidden = true;
  document.getElementById("admin-new")!.addEventListener("click", () => fillForm());
  document.getElementById("admin-room-new")!.addEventListener("click", () => void createPartySketch());
  document.getElementById("admin-categories-save")!.addEventListener("click", async () => {
    const status = document.getElementById("admin-categories-status")!;
    status.textContent = "Saving…";
    try {
      categoryNames = await Online.updateCategoryOrder(categoryNames);
      status.textContent = "Saved";
    } catch (cause) {
      status.textContent = cause instanceof Error ? cause.message : String(cause);
    }
  });
  document.getElementById("admin-category-add-button")!.addEventListener("click", () => {
    const input = document.getElementById("admin-category-new") as HTMLInputElement;
    const name = input.value.trim();
    if (!name || categoryNames.includes(name)) return;
    categoryNames.push(name);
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
      await Online.deleteStudent(id);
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
      username: (document.getElementById("admin-username") as HTMLInputElement).value.trim(),
      displayName: (document.getElementById("admin-display-name") as HTMLInputElement).value.trim(),
      password: (document.getElementById("admin-password") as HTMLInputElement).value,
      role: (document.getElementById("admin-role") as HTMLSelectElement).value as "student" | "admin",
      sectionId: (document.getElementById("admin-section") as HTMLSelectElement).value || null,
      className: (document.getElementById("admin-class") as HTMLSelectElement).value,
    };
    try {
      if (id) await Online.updateStudent(id, { ...input, password: input.password || undefined });
      else await Online.createUser(input);
      form.hidden = true;
      error.textContent = "";
      await loadUsers();
    } catch (cause) {
      error.textContent = cause instanceof Error ? cause.message : String(cause);
    }
  });
  try {
    await loadUsers();
  } catch (cause) {
    document.getElementById("admin-users")!.textContent = cause instanceof Error ? cause.message : String(cause);
  }
}
