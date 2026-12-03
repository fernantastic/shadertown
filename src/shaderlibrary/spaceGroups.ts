import type { SketchSummary } from "../online";
import type { StudioGroup } from "../studioGroups";
import { confirmPopup } from "./popup";
import { listStudioGallery, studioApi, studioQuery, type Studio } from "./studioNavigation";

function button(label: string, action: () => void) {
  const control = document.createElement("button");
  control.type = "button";
  control.textContent = label;
  control.onclick = action;
  return control;
}

export function setupSpaceGroups(did: string) {
  const panel = document.getElementById("spaces-groups")!;
  const list = document.getElementById("spaces-group-list")!;
  const showcase = document.querySelector<HTMLAnchorElement>("#spaces-showcase-edit")!;
  const status = document.getElementById("spaces-group-status")!;
  const form = document.querySelector<HTMLFormElement>("#spaces-group-create")!;
  const submit = form.querySelector("button")!;
  let active: Studio | undefined;
  let mutation = false;
  let createKey: string | undefined;

  const report = (error: unknown) => { status.textContent = error instanceof Error ? error.message : String(error); };

  async function mutate(space: Studio, data: object) {
    if (mutation || active !== space) return false;
    mutation = true;
    form.inert = true;
    list.inert = true;
    status.textContent = "Saving Groups…";
    try {
      await studioApi("/groups", "POST", { space: space.uri, ...data });
      if (active === space) await refresh(space);
      return true;
    } catch (error) {
      if (active === space) report(error);
      return false;
    } finally {
      mutation = false;
      form.inert = false;
      list.inert = false;
    }
  }

  async function refresh(space: Studio) {
    list.setAttribute("aria-busy", "true");
    status.textContent = "Loading Groups…";
    try {
      const [{ groups }, sketches] = await Promise.all([
        studioApi<{ groups: StudioGroup[] }>(`/groups?${studioQuery(space.uri)}`),
        listStudioGallery(space.uri, did),
      ]);
      if (active !== space) return;
      const byId = new Map(sketches.map(sketch => [sketch.id, sketch]));
      const custom = groups.filter(group => !group.builtIn);
      const expanded = new Set(Array.from(list.querySelectorAll<HTMLDetailsElement>("details[open]"), row => row.dataset.group));
      list.replaceChildren(...groups.map(group => {
        const row = document.createElement("details");
        row.dataset.group = group.id;
        row.open = expanded.has(group.id);
        const title = document.createElement("summary");
        title.textContent = group.title;
        row.append(title);
        if (space.owned) {
          const actions = document.createElement("div");
          actions.className = "space-group-actions";
          if (!group.builtIn) {
            const name = document.createElement("input");
            name.value = group.title;
            name.maxLength = 80;
            name.setAttribute("aria-label", `Name for ${group.title}`);
            const change = (action: string, more: object = {}) => mutate(space, { action, group: group.id, ...more });
            const up = button("Move up", () => void change("move", { direction: "up" }));
            const down = button("Move down", () => void change("move", { direction: "down" }));
            up.disabled = custom[0] === group;
            down.disabled = custom.at(-1) === group;
            actions.append(name, button("Rename", () => void change("rename", { title: name.value })), up, down,
              button("Remove Group", async () => {
                if (await confirmPopup("Remove Group?", `Remove ${group.title} from this Space? Its shaders will stay in Browse.`, "Remove Group")) {
                  void change("remove");
                }
              }));
          }
          const picker = document.createElement("select");
          picker.setAttribute("aria-label", `Shader to add to ${group.title}`);
          picker.add(new Option("Choose a shader", ""));
          for (const sketch of sketches) {
            if (!group.sketches.includes(sketch.id)) picker.add(new Option(`${sketch.title} · ${sketch.ownerName}`, sketch.id));
          }
          const add = button("Add shader", () => void mutate(space, { action: "assign", group: group.id, sketch: picker.value }));
          add.disabled = true;
          picker.onchange = () => { add.disabled = !picker.value; };
          actions.append(picker, add);
          row.append(actions);
        }
        const entries = document.createElement("ul");
        for (const id of group.sketches) {
          const sketch: SketchSummary | undefined = byId.get(id);
          if (!sketch && !space.owned) continue;
          const item = document.createElement("li");
          if (sketch) {
            const link = document.createElement("a");
            link.href = `/sketch/${encodeURIComponent(id)}`;
            link.textContent = sketch.title;
            item.append(link);
          } else {
            item.textContent = "Unavailable shader";
          }
          if (space.owned) item.append(button("Remove from Group", () => void mutate(space, { action: "unassign", group: group.id, sketch: id })));
          entries.append(item);
        }
        if (!entries.childElementCount) {
          const empty = document.createElement("p");
          empty.textContent = "No shaders in this Group yet.";
          row.append(empty);
        } else {
          row.append(entries);
        }
        return row;
      }));
      status.textContent = "";
      submit.disabled = false;
    } catch (error) {
      if (active === space) report(error);
    } finally {
      if (active === space) list.removeAttribute("aria-busy");
    }
  }

  form.onsubmit = async event => {
    event.preventDefault();
    const space = active;
    if (!space?.owned || mutation) return;
    if (await mutate(space, { action: "create", group: createKey ??= crypto.randomUUID(), title: new FormData(form).get("title") })) {
      if (active === space) {
        createKey = undefined;
        form.reset();
      }
    }
  };

  const observer = new IntersectionObserver(entries => {
    if (active && entries.some(entry => entry.isIntersecting)) {
      observer.disconnect();
      void refresh(active);
    }
  }, { rootMargin: "160px" });

  return (space?: Studio) => {
    observer.disconnect();
    active = space;
    createKey = undefined;
    panel.hidden = !space;
    form.hidden = !space?.owned;
    showcase.hidden = !space?.owned;
    if (space?.owned) showcase.href = `/showcase/edit?${studioQuery(space.uri)}`;
    form.reset();
    submit.disabled = true;
    list.replaceChildren();
    if (space) observer.observe(panel);
  };
}
