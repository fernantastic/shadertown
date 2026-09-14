import * as Online from "../online";

async function requireUser(): Promise<Online.OnlineUser> {
  const existing = await Online.me().catch(() => null);
  const scrim = document.getElementById("account-scrim")!;
  if (existing) {
    scrim.hidden = true;
    return existing;
  }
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

function fillForm(user?: Online.AdminUserRecord): void {
  const form = document.getElementById("admin-form") as HTMLFormElement;
  const password = document.getElementById("admin-password") as HTMLInputElement;
  const role = document.getElementById("admin-role") as HTMLSelectElement;
  const select = document.getElementById("admin-section") as HTMLSelectElement;
  form.hidden = false;
  (document.getElementById("admin-user-id") as HTMLInputElement).value = user?.id ?? "";
  (document.getElementById("admin-display-name") as HTMLInputElement).value = user?.display_name ?? "";
  (document.getElementById("admin-username") as HTMLInputElement).value = user?.username ?? "";
  role.value = user?.role ?? "student";
  password.value = "";
  password.required = !user;
  select.replaceChildren();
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
  list.replaceChildren();
  for (const user of data.users) {
    const row = document.createElement("div");
    row.className = "admin-user-row";
    const name = document.createElement("strong");
    name.textContent = user.display_name;
    const username = document.createElement("span");
    username.textContent = user.username;
    const section = document.createElement("span");
    section.textContent = `${user.role} · ${user.section_name ?? "All Sections"}`;
    const edit = document.createElement("button");
    edit.type = "button";
    edit.textContent = "Edit";
    edit.addEventListener("click", () => fillForm(user));
    row.append(name, username, section, edit);
    list.appendChild(row);
  }
}

export async function initAdmin(): Promise<void> {
  const user = await requireUser();
  if (user.role !== "admin") {
    window.location.href = "/browse";
    return;
  }
  document.getElementById("header-signin")!.textContent = user.displayName;
  document.getElementById("header-title-class")!.textContent = "Fall 2026: All Sections";
  document.getElementById("header-menu")!.addEventListener("click", () => { window.location.href = "/browse"; });
  document.getElementById("header-browse")!.addEventListener("click", () => { window.location.href = "/browse"; });
  document.getElementById("header-new")!.addEventListener("click", () => { window.location.href = "/browse"; });
  document.getElementById("header-admin")!.hidden = true;
  document.getElementById("admin-new")!.addEventListener("click", () => fillForm());
  const form = document.getElementById("admin-form") as HTMLFormElement;
  const error = document.getElementById("admin-error")!;
  document.getElementById("admin-cancel")!.addEventListener("click", () => {
    form.hidden = true;
    error.textContent = "";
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
