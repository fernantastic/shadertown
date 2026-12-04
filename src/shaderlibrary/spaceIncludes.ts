import type { editor as MonacoEditor } from "monaco-editor";
import { spaceIncludeFilename, spaceIncludePrefix, type SpaceInclude } from "../spaceIncludes";
import { GLSL_LANGUAGE_ID } from "./editor/glslLanguage";
import { loadMonaco } from "./editor/loadMonaco";
import { closePopupOnBackdrop, confirmPopup, confirmUnsavedChanges } from "./popup";
import { studioApi, studioQuery, type Studio } from "./studioNavigation";

export function setupSpaceIncludes() {
  const panel = document.getElementById("spaces-includes")!;
  const list = document.getElementById("spaces-includes-list")!;
  const status = document.getElementById("spaces-includes-status")!;
  const add = document.querySelector<HTMLButtonElement>("#spaces-includes-new")!;
  const naming = document.querySelector<HTMLDialogElement>("#spaces-include-name")!;
  const form = naming.querySelector("form")!;
  const nameInput = form.querySelector("input")!;
  const nameStatus = naming.querySelector<HTMLElement>('[role="status"]')!;
  const dialog = document.querySelector<HTMLDialogElement>("#spaces-include-editor")!;
  const title = dialog.querySelector("h2")!;
  const code = document.getElementById("spaces-include-code")!;
  const editorStatus = dialog.querySelector<HTMLElement>('[role="status"]')!;
  const saveButton = dialog.querySelector<HTMLButtonElement>("[data-save]")!;
  let active: Studio | undefined;
  let files: SpaceInclude[] = [];
  let generation = 0;
  let current: SpaceInclude | undefined;
  let editor: MonacoEditor.IStandaloneCodeEditor | undefined;
  let saving = false;
  let closing = false;

  const message = (cause: unknown) => cause instanceof Error ? cause.message : String(cause);
  const endpoint = (space: Studio) => `/includes?${studioQuery(space.uri)}`;
  const dirty = () => !!editor && !!current?.editable && (!current.cid || editor.getValue() !== current.source);
  const syncSave = () => { saveButton.disabled = !dirty() || saving; };

  async function load(space: Studio) {
    const request = ++generation;
    add.disabled = true;
    list.setAttribute("aria-busy", "true");
    try {
      const result = await studioApi<{ files: SpaceInclude[]; writable: boolean }>(endpoint(space));
      if (request !== generation || active !== space) return;
      files = result.files;
      add.disabled = !result.writable;
      list.replaceChildren(...files.map(file => {
        const row = document.createElement("li");
        const directive = document.createElement("code");
        directive.textContent = `#include "${spaceIncludePrefix}${file.name}"`;
        const edit = document.createElement("button");
        edit.type = "button";
        edit.textContent = file.editable ? "Edit" : "View";
        edit.onclick = () => void openEditor(file);
        row.append(directive, " ", edit);
        if (file.editable) {
          const remove = document.createElement("button");
          remove.type = "button";
          remove.textContent = "Remove";
          remove.onclick = async () => {
            if (!await confirmPopup("Remove shader file?", `Remove ${file.name} from this Space?`, "Remove")) return;
            remove.disabled = true;
            try {
              await studioApi(endpoint(space), "DELETE", { name: file.name, cid: file.cid });
              if (active === space) await load(space);
            } catch (cause) {
              if (active === space) status.textContent = message(cause);
            } finally {
              remove.disabled = false;
            }
          };
          row.append(" ", remove);
        }
        return row;
      }));
      status.textContent = "";
    } catch (cause) {
      if (request === generation) status.textContent = message(cause);
    } finally {
      if (request === generation) list.removeAttribute("aria-busy");
    }
  }

  async function openEditor(file: SpaceInclude) {
    current = file;
    title.textContent = file.name;
    editorStatus.textContent = "";
    syncSave();
    dialog.showModal();
    try {
      const monaco = await loadMonaco(false);
      if (!dialog.open || current !== file) return;
      editor = monaco.editor.create(code, {
        value: file.source,
        language: GLSL_LANGUAGE_ID,
        theme: "vs-dark",
        automaticLayout: true,
        readOnly: !file.editable,
        minimap: { enabled: false },
        ariaLabel: file.name,
      });
      editor.onDidChangeModelContent(() => {
        if (editorStatus.textContent === "Saved") editorStatus.textContent = "";
        syncSave();
      });
      syncSave();
      editor.focus();
    } catch (cause) {
      if (dialog.open && current === file) editorStatus.textContent = message(cause);
    }
  }

  async function save(): Promise<boolean> {
    if (!active || !current || !editor || saving || !dirty()) return false;
    const space = active;
    const source = editor.getValue();
    saving = true;
    syncSave();
    editor.updateOptions({ readOnly: true });
    editorStatus.textContent = "";
    try {
      const { file } = await studioApi<{ file: SpaceInclude }>(endpoint(space), current.cid ? "PATCH" : "POST", {
        name: current.name, source, cid: current.cid,
      });
      current = file;
      editorStatus.textContent = "Saved";
      if (active === space) void load(space);
      return true;
    } catch (cause) {
      editorStatus.textContent = message(cause);
      return false;
    } finally {
      saving = false;
      editor.updateOptions({ readOnly: !current.editable });
      syncSave();
    }
  }

  async function closeEditor() {
    if (saving || closing) return;
    closing = true;
    try {
      if (!dirty() || await confirmUnsavedChanges({
        kind: "shader",
        message: "You have unsaved changes to this shader file.",
        save,
        saveError: () => editorStatus.textContent,
      })) dialog.close();
    } finally {
      closing = false;
    }
  }

  naming.querySelector<HTMLButtonElement>("[data-close]")!.onclick = () => naming.close();
  closePopupOnBackdrop(naming);
  add.onclick = () => {
    form.reset();
    nameStatus.textContent = "";
    naming.showModal();
  };
  form.onsubmit = event => {
    event.preventDefault();
    let name = nameInput.value.trim();
    name = name.replace(/\.frag$/i, "") + ".frag";
    if (!spaceIncludeFilename.test(name)) {
      nameStatus.textContent = "Use up to 80 letters, numbers, underscores, or hyphens, starting with a letter or number.";
      return;
    }
    if (files.some(file => file.name === name)) {
      nameStatus.textContent = "A shader file with that name already exists.";
      return;
    }
    naming.close();
    void openEditor({ name, source: "", editable: true, cid: "" });
  };
  saveButton.onclick = () => void save();
  dialog.querySelector<HTMLButtonElement>("[data-close]")!.onclick = () => void closeEditor();
  closePopupOnBackdrop(dialog, () => void closeEditor());
  dialog.addEventListener("cancel", event => {
    event.preventDefault();
    void closeEditor();
  });
  dialog.addEventListener("close", () => {
    const model = editor?.getModel();
    editor?.dispose();
    model?.dispose();
    editor = undefined;
    current = undefined;
  });
  window.addEventListener("beforeunload", event => {
    if (!dirty()) return;
    event.preventDefault();
    event.returnValue = "";
  });

  return (space?: Studio) => {
    active = space;
    generation++;
    files = [];
    list.replaceChildren();
    list.removeAttribute("aria-busy");
    status.textContent = "";
    panel.hidden = !space;
    add.disabled = true;
    if (space) void load(space);
  };
}
