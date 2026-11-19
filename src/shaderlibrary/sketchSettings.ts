import { sharePath } from "../publicLinks";

export interface SketchPlaybackSettings {
  duration: number;
  fadeInOut: boolean;
  fadeInDuration: number;
  fadeOutDuration: number;
}

export function normalizeSketchPlayback(value: Partial<SketchPlaybackSettings> = {}): SketchPlaybackSettings {
  const number = (value: number | undefined, fallback: number, min: number) => typeof value === "number" && Number.isFinite(value) ? Math.max(min, value) : fallback;
  return {
    duration: number(value.duration, 120, 0.01),
    fadeInOut: value.fadeInOut === true,
    fadeInDuration: number(value.fadeInDuration, 3, 0),
    fadeOutDuration: number(value.fadeOutDuration, 5, 0),
  };
}

export function sketchPlaybackFade(time: number, settings: SketchPlaybackSettings): number {
  if (!settings.fadeInOut) return 1;
  const fadeIn = settings.fadeInDuration > 0 ? time / settings.fadeInDuration : 1;
  const fadeOut = settings.fadeOutDuration > 0 ? (settings.duration - time) / settings.fadeOutDuration : 1;
  return Math.max(0, Math.min(1, fadeIn, fadeOut));
}

export interface SketchRenderSettingsState {
  mainDownsample: number;
  fixedResolution: number | null;
}

export interface SketchMetadata {
  kind?: "sketch" | "demo";
  id: string | null;
  shortId?: string;
  title: string;
  note: string;
  category: string;
  className: string;
  editableBy: "only_me" | "everyone";
  purpose: "party" | null;
  canSetEditableBy: boolean;
  canSetPermissions?: boolean;
  sectionId: string | null;
  visibility: "private" | "class" | "professor";
  editable: boolean;
  manageable: boolean;
  publicLink: string | null;
  historical: boolean;
  isAdmin: boolean;
  isVisitor?: boolean;
  sections: Array<{ id: string; name: string }>;
  categories: Array<{ id: string; name: string }>;
  classes: string[];
}

export type SketchMetadataChanges = Partial<Pick<SketchMetadata, "title" | "note" | "category" | "className" | "editableBy" | "sectionId" | "visibility">>;

export interface PublicLinkActions {
  create(): Promise<string>;
  revoke(): Promise<void>;
}

export function createSketchMetadataSettings(
  metadata: SketchMetadata,
  changes: SketchMetadataChanges,
  onChange: () => void,
  onFork?: () => void,
  publicLinkActions?: PublicLinkActions,
  confirmAction: (title: string, message: string, confirmLabel: string) => Promise<boolean> = async (_title, message, _confirmLabel) => window.confirm(message),
): HTMLElement {
  const root = document.createElement("div");
  root.className = "sketch-metadata-settings";
  const editable = metadata.editable && !metadata.historical;
  const canEditVisitorPermissions = !metadata.isVisitor || (metadata.manageable && metadata.visibility === "private");
  let sectionControl: HTMLSelectElement | null = null;
  const row = (labelText: string, control: HTMLElement) => {
    const label = document.createElement(control.matches("input, textarea, select") ? "label" : "div");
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
    notice.append(metadata.kind === "demo" ? "This demo is read only. " : "This shader is read only, fork it to make your own copy. ");
    if (onFork) {
      const fork = document.createElement("a");
      fork.href = "#fork";
      fork.textContent = metadata.kind === "demo" ? "Use Save As to make your own version" : "Fork this shader";
      fork.addEventListener("click", (event) => {
        event.preventDefault();
        onFork();
      });
      notice.appendChild(fork);
    }
    root.appendChild(notice);
  }
  if (metadata.kind === "demo") heading("Info");
  text("name", "title");
  text("note", "note", true);
  heading("Permissions");
  if (metadata.purpose === "party") {
    const visibility = document.createElement("span");
    visibility.textContent = "Logged-in students with the link";
    row("visible to", visibility);
    const editableBy = document.createElement("span");
    editableBy.textContent = "Anyone";
    row("editable by", editableBy);
  } else {
  const visibilityValue = String(changes.visibility ?? metadata.visibility);
  const myList = metadata.kind === "demo" ? "My Demos" : "My Shaders";
  const visibilityOptions: Array<[string, string]> = [["private", `Only in '${myList}'`]];
  const teacherList = metadata.kind === "demo" ? "Teacher's Demos" : "Teacher's Shaders";
  if (!metadata.isVisitor) {
    visibilityOptions.push(["class", "Class Showcase"]);
    if (metadata.isAdmin) visibilityOptions.push(["professor", teacherList]);
  }
  const visibilityNote = document.createElement("small");
  const syncVisibilityNote = (value: string) => {
    visibilityNote.textContent = value === "private" ? `Shown only in ${myList}. Logged-in users with the link can view it.` : value === "class" ? "Shown in Class Showcase." : `Shown in ${teacherList}.`;
  };
  const visibility = select("show in", visibilityValue, visibilityOptions, (value) => {
    changes.visibility = value as SketchMetadata["visibility"];
    const activeSection = changes.sectionId === undefined ? metadata.sectionId : changes.sectionId;
    if (metadata.kind !== "demo" && value === "class" && !activeSection && metadata.sections[0]) changes.sectionId = metadata.sections[0].id;
    if (sectionControl) sectionControl.value = (changes.sectionId === undefined ? metadata.sectionId : changes.sectionId) ?? "";
    syncVisibilityNote(value);
  });
  visibility.disabled ||= metadata.canSetPermissions === false;
  syncVisibilityNote(visibilityValue);
  row("", visibilityNote);
  if (metadata.isVisitor && visibilityValue !== "private") {
    const current = new Option(visibilityValue === "class" ? "Class Showcase" : teacherList, visibilityValue);
    current.hidden = true;
    current.disabled = true;
    visibility.appendChild(current);
    current.selected = true;
  }
  if (metadata.kind !== "demo" && metadata.canSetEditableBy && canEditVisitorPermissions && (!metadata.isVisitor || metadata.editableBy === "everyone")) {
    const editableByWarning = document.createElement("small");
    const editableOptions: Array<[string, string]> = [["only_me", "Only me"], ["everyone", "Anyone"]];
    const editableBy = select("editable by", String(changes.editableBy ?? metadata.editableBy), editableOptions, (value) => {
      changes.editableBy = value as SketchMetadata["editableBy"];
      editableByWarning.hidden = value !== "everyone";
    });
    if (metadata.isVisitor) {
      const current = editableBy.options[1];
      current.hidden = true;
      current.disabled = true;
    }
    editableByWarning.textContent = "Anyone who can open this shader can edit it.";
    editableByWarning.hidden = editableBy.value !== "everyone";
    row("", editableByWarning);
  }
  }
  // if (editable && visibilityValue === "private") {
  //   const publish = document.createElement("button");
  //   publish.type = "button";
  //   publish.className = "code-sketch-save";
  //   publish.textContent = "Publish to the class";
  //   publish.addEventListener("click", () => {
  //     if (!window.confirm("Publish this shader to your section?")) return;
  //     changes.visibility = "class";
  //     changes.editableBy = "only_me";
  //     visibility.value = "class";
  //     visibilityNote.textContent = "Published to the class.";
  //     onChange();
  //   });
  //   row("", publish);
  // }
  if (metadata.manageable && metadata.id && publicLinkActions) {
    heading("Share");
    const classLinkSection = document.createElement("div");
    classLinkSection.className = "code-sketch-public-link";
    const classLink = new URL(sharePath(metadata.kind ?? "sketch", metadata.shortId ?? metadata.id), window.location.origin).toString();
    const copyClassLink = document.createElement("button");
    copyClassLink.type = "button";
    copyClassLink.className = "code-sketch-save";
    copyClassLink.textContent = "COPY LINK FOR OTHER STUDENTS";
    copyClassLink.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(classLink);
        copyClassLink.textContent = "LINK COPIED";
      } catch {
        copyClassLink.textContent = "COPY FAILED";
      }
      window.setTimeout(() => { copyClassLink.textContent = "COPY LINK FOR OTHER STUDENTS"; }, 1800);
    });
    const classLinkNote = document.createElement("small");
    classLinkNote.textContent = `Other logged-in students can use this link to see the ${metadata.kind === "demo" ? "demo" : "shader"}.`;
    const classLinkControls = document.createElement("div");
    classLinkControls.appendChild(copyClassLink);
    classLinkSection.append(classLinkControls, classLinkNote);
    row("class link", classLinkSection);
    const publicLinkSection = document.createElement("div");
    publicLinkSection.className = "code-sketch-public-link";

    const controls = document.createElement("div");
    const renderPublicLink = () => {
      controls.replaceChildren();
      if (!metadata.publicLink) {
        const makePublic = document.createElement("button");
        makePublic.type = "button";
        makePublic.className = "code-sketch-save";
        makePublic.textContent = "MAKE PUBLIC LINK";
        makePublic.addEventListener("click", async () => {
          if (!await confirmAction("Make public link", "Anyone with the link can view. This will be visible to the internet. Continue?", "Make public link")) return;
          makePublic.disabled = true;
          makePublic.textContent = "CREATING…";
          try {
            metadata.publicLink = await publicLinkActions.create();
            renderPublicLink();
          } catch (cause) {
            makePublic.disabled = false;
            makePublic.textContent = cause instanceof Error ? cause.message : "CREATE FAILED";
          }
        });
        controls.appendChild(makePublic);
        return;
      }
      const publicUrl = new URL(metadata.publicLink, window.location.origin);
      if (metadata.kind === "demo") publicUrl.searchParams.set("kiosk", "");
      const link = publicUrl.toString();
      const copy = document.createElement("button");
      copy.type = "button";
      copy.className = "code-sketch-save";
      copy.textContent = "COPY PUBLIC LINK";
      copy.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(link);
          copy.textContent = "LINK COPIED";
        } catch {
          copy.textContent = "COPY FAILED";
        }
        window.setTimeout(() => { copy.textContent = "COPY PUBLIC LINK"; }, 1800);
      });
      const revoke = document.createElement("button");
      revoke.type = "button";
      revoke.className = "code-sketch-save";
      revoke.textContent = "REMOVE PUBLIC LINK";
      revoke.addEventListener("click", async () => {
        if (!await confirmAction("Remove public link", "Remove this public link? Anyone using it will lose access.", "Remove public link")) return;
        revoke.disabled = true;
        try {
          await publicLinkActions.revoke();
          metadata.publicLink = null;
          renderPublicLink();
        } catch (cause) {
          revoke.disabled = false;
          revoke.textContent = cause instanceof Error ? cause.message : "REMOVE FAILED";
        }
      });
      controls.append(copy, revoke);
    };
      renderPublicLink();
      const warning = document.createElement("small");
      const internetWarning = document.createElement("strong");
      internetWarning.textContent = "! A public link can be used by anyone online outside the class. !";
      warning.append("A public link is to share with friends without a class account.", document.createElement("br"), internetWarning);
    publicLinkSection.append(controls, warning);
    row("public link", publicLinkSection);
  }
  heading("Organization");
  select("category", String(changes.category ?? metadata.category), [["", ""], ...metadata.categories.map((category) => [category.id, category.name] as [string, string])], (value) => {
    changes.category = value;
  });

  if (metadata.isAdmin) {
    sectionControl = select("section", String((changes.sectionId === undefined ? metadata.sectionId : changes.sectionId) ?? ""), [["", "All sections"], ...metadata.sections.map((item) => [item.id, item.name] as [string, string])], (value) => {
      changes.sectionId = value || null;
    });
    select("class", String(changes.className ?? metadata.className), [["", "No class"], ...metadata.classes.map((value) => [value, value] as [string, string])], (value) => {
      changes.className = value;
    });
  }
  if (!editable) {
    const permissions = [...root.querySelectorAll<HTMLHeadingElement>("h3")].find((heading) => heading.textContent === "Permissions");
    if (permissions) {
      let next = permissions.nextElementSibling;
      permissions.remove();
      while (next && !(next instanceof HTMLHeadingElement)) {
        const current = next;
        next = next.nextElementSibling;
        current.remove();
      }
    }
  }
  if (metadata.kind === "demo") {
    const headings = [...root.querySelectorAll<HTMLHeadingElement>("h3")];
    const permissions = headings.find(heading => heading.textContent === "Permissions");
    const share = headings.find(heading => heading.textContent === "Share");
    const organization = headings.find(heading => heading.textContent === "Organization");
    if (permissions && share && organization) {
      const section = document.createDocumentFragment();
      let current: Element | null = permissions;
      while (current && current !== share) {
        const next: Element | null = current.nextElementSibling;
        section.append(current);
        current = next;
      }
      root.insertBefore(section, organization);
    }
  }
  return root;
}

export function sketchRenderWarnings(state: SketchRenderSettingsState, globalDownsample: number | null): string[] {
  const warnings: string[] = [];
  if (state.fixedResolution !== null) warnings.push("Fixed resolution overrides this setting.");
  if (globalDownsample != null && globalDownsample < state.mainDownsample) warnings.push("Warning: the global downsample setting is lower and will be used.");
  return warnings;
}
