export interface SketchRenderSettingsState {
  mainDownsample: number;
  fixedResolution: number | null;
}

export interface SketchMetadata {
  title: string;
  note: string;
  category: string;
  className: string;
  editableBy: "only_me" | "everyone";
  sectionId: string | null;
  visibility: "private" | "class" | "professor";
  editable: boolean;
  historical: boolean;
  isAdmin: boolean;
  sections: Array<{ id: string; name: string }>;
  categories: string[];
  classes: string[];
}

export type SketchMetadataChanges = Partial<Pick<SketchMetadata, "title" | "note" | "category" | "className" | "editableBy" | "sectionId" | "visibility">>;

export function createSketchMetadataSettings(
  metadata: SketchMetadata,
  changes: SketchMetadataChanges,
  onChange: () => void,
  onFork?: () => void,
): HTMLElement {
  const root = document.createElement("div");
  root.className = "sketch-metadata-settings";
  const editable = metadata.editable && !metadata.historical;
  const row = (labelText: string, control: HTMLElement) => {
    const label = document.createElement("label");
    label.className = "code-sketch-row";
    const caption = document.createElement("span");
    caption.className = "code-sketch-label";
    caption.textContent = labelText;
    label.append(caption, control);
    root.appendChild(label);
  };
  const heading = (text: string) => {
    const element = document.createElement("h3");
    element.textContent = text;
    root.appendChild(element);
  };
  const text = (label: string, key: "title" | "note", multiline = false) => {
    const control = multiline ? document.createElement("textarea") : document.createElement("input");
    control.className = "code-sketch-input";
    control.value = String(changes[key] ?? metadata[key]);
    control.disabled = !editable;
    control.addEventListener("input", () => {
      changes[key] = control.value;
      onChange();
    });
    row(label, control);
  };
  const select = (label: string, value: string, options: Array<[string, string]>, change: (value: string) => void) => {
    const control = document.createElement("select");
    control.className = "code-sketch-input";
    control.disabled = !editable;
    for (const [optionValue, optionLabel] of options) {
      const option = document.createElement("option");
      option.value = optionValue;
      option.textContent = optionLabel;
      option.selected = optionValue === value;
      control.appendChild(option);
    }
    control.addEventListener("change", () => {
      change(control.value);
      onChange();
    });
    row(label, control);
    return control;
  };
  if (!editable) {
    const notice = document.createElement("div");
    notice.className = "code-sketch-readonly-notice";
    notice.append("This shader is read only, fork it to make your own copy. ");
    if (onFork) {
      const fork = document.createElement("a");
      fork.href = "#fork";
      fork.textContent = "Fork this shader";
      fork.addEventListener("click", (event) => {
        event.preventDefault();
        onFork();
      });
      notice.appendChild(fork);
    }
    root.appendChild(notice);
  }
  text("name", "title");
  text("note", "note", true);
  heading("Permissions");
  const visibilityValue = String(changes.visibility ?? metadata.visibility);
  const visibilityOptions: Array<[string, string]> = [["private", "Mine only"], ["class", "Visible to my section"]];
  if (metadata.isAdmin) visibilityOptions.push(["professor", "Professor shaders"]);
  const visibilityNote = document.createElement("small");
  const syncVisibilityNote = (value: string) => {
    visibilityNote.textContent = value === "private" ? "The shader will be visible to you only." : "The shader will be visible to others!";
  };
  const visibility = select("visibility", visibilityValue, visibilityOptions, (value) => {
    changes.visibility = value as SketchMetadata["visibility"];
    if (value === "class" && !changes.sectionId && !metadata.sectionId && metadata.sections[0]) changes.sectionId = metadata.sections[0].id;
    syncVisibilityNote(value);
  });
  syncVisibilityNote(visibilityValue);
  row("", visibilityNote);
  if (editable && visibilityValue === "private") {
    const publish = document.createElement("button");
    publish.type = "button";
    publish.className = "code-sketch-save";
    publish.textContent = "Publish to the class";
    publish.addEventListener("click", () => {
      if (!window.confirm("Publish this shader to your section?")) return;
      changes.visibility = "class";
      changes.editableBy = "only_me";
      visibility.value = "class";
      visibilityNote.textContent = "Published to the class.";
      onChange();
    });
    row("", publish);
  }
  if (metadata.isAdmin) {
    const editableByWarning = document.createElement("small");
    const editableBy = select("editable by", String(changes.editableBy ?? metadata.editableBy), [["only_me", "Only me"], ["everyone", "Everyone"]], (value) => {
      changes.editableBy = value as SketchMetadata["editableBy"];
      editableByWarning.hidden = value !== "everyone";
    });
    editableByWarning.textContent = "anyone can edit this!";
    editableByWarning.hidden = editableBy.value !== "everyone";
    row("", editableByWarning);
    select("section", String(changes.sectionId ?? metadata.sectionId ?? ""), [["", "All sections"], ...metadata.sections.map((item) => [item.id, item.name] as [string, string])], (value) => {
      changes.sectionId = value || null;
    });
    heading("Data");
    select("category", String(changes.category ?? metadata.category), [["", "Uncategorized"], ...metadata.categories.map((value) => [value, value] as [string, string])], (value) => {
      changes.category = value;
    });
    select("class", String(changes.className ?? metadata.className), [["", "No class"], ...metadata.classes.map((value) => [value, value] as [string, string])], (value) => {
      changes.className = value;
    });
  }
  return root;
}

export function sketchRenderWarnings(state: SketchRenderSettingsState, globalDownsample: number | null): string[] {
  const warnings: string[] = [];
  if (state.fixedResolution !== null) warnings.push("Warning: fixed resolution is enabled and overrides this downsample setting.");
  if (globalDownsample != null && globalDownsample < state.mainDownsample) warnings.push("Warning: the global downsample setting is lower and will be used.");
  return warnings;
}
