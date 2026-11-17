import { debugToolsEnabled } from "../Debug";
import { demoKeyframeKeys, demoUniformControls } from "../demoUniforms";
import { KEY_CODES, keyConstant } from "../Interaction";
import { GUI } from "../thirdparty/tweaks/tweaks/gui";
import type { Target } from "../thirdparty/tweaks/tweaks/gui";
import type { TweakGroup } from "../thirdparty/tweaks/tweaks/tweaks";
import type { ShaderCanvas } from "../ShaderCanvas";
import type { Tweaking } from "./Tweaking";
import { runtimeKeys, syncAutoRuntimeUniforms } from "./experiment";
import { BUILTIN_UNIFORMS } from "../UniformParser";
import { SnapshotTimeline } from "./timeline/SnapshotTimeline";
import { setOnColorEdit } from "../utils/colorPicker";
import { isRandomizable, mutateGroup, randomizeGroup } from "./randomize";
import { selectTrack, setHoverKey, getHoverKey, scrollRowIntoView } from "./timeline/timelineWindow";
import {
  deleteVariationAction,
  getVersions,
  newVariationAction,
  rememberSelection,
  setAsMain,
  switchVariation,
} from "./state";

/** A `<{dot}>LABEL` when dirty, else a plain `LABEL` — the unsaved-marker idiom. */
export function dirtyLabel(label: string, dirty: boolean, width: string): string {
  return dirty
    ? `<{dot}>${label}&nbsp;&nbsp;::.color_6.padded_right.${width}`
    : `${label}::.${width}`;
}

export function loadWatched(tweaks: Tweaking): void {
  try {
    const raw = localStorage.getItem(tweaks.WATCHED_KEY);
    if (raw) tweaks.watchedKeys = new Set(JSON.parse(raw));
  } catch {
    // Ignore corrupt localStorage data.
  }
}

export function saveWatched(tweaks: Tweaking): void {
  localStorage.setItem(
    tweaks.WATCHED_KEY,
    JSON.stringify([...tweaks.watchedKeys]),
  );
}

// Group keys tinted last frame, so rows no longer driven get un-flagged.
const timelineTintedKeys = new Set<string>();

/** Maps a namespace property object to its key ("shape / count"), populated
 *  each frame from the namespace so the GUI user-edit hook can resolve the
 *  namespace key from the widget's target (StateProp). */
const propToKey = new WeakMap<object, string>();

/** Flag the value-group props the active snapshot timeline drives so the panel
 *  tints those rows (see `.has_timeline` in the lib's row renderer). Recomputed
 *  each frame; the flag's value is the per-key mode ("absolute"/"relative") so
 *  the tint can distinguish the two. */
function markTimelineControlled(tweaks: Tweaking): void {
  const ns = tweaks.valuesGroup?.nameSpace as Record<string, any> | undefined;
  if (!ns) return;
  if (document.body.classList.contains("timelines-disabled")) {
    for (const k of timelineTintedKeys) if (ns[k]) ns[k].timelineControlled = undefined;
    timelineTintedKeys.clear();
    return;
  }
  const tl = tweaks.sketch?.snapshotTimelines?.find(
    (t) => t.id === tweaks.sketch?.activeSnapshotTimeline,
  );
  const next = new Map<string, string>();
  if (tl) for (const k of tl.trackKeys()) if (ns[k]) next.set(k, tl.effectiveMode(k));
  for (const k of timelineTintedKeys) if (!next.has(k) && ns[k]) ns[k].timelineControlled = undefined;
  timelineTintedKeys.clear();
  for (const [k, mode] of next) {
    ns[k].timelineControlled = mode;
    timelineTintedKeys.add(k);
  }
}

// Group keys tinted last frame, so a row whose lock changed (or that leaves
// lock mode) is un-flagged — the same bookkeeping timelineTintedKeys does for
// the timeline tint.
const lockTintedKeys = new Set<string>();

/**
 * Flag the value props the library's row renderer should tint (`.lock_tint`).
 *
 * The tint marks the rows Randomize and Mutate are still free to move, not the
 * locked ones: locking is subtractive, so what you are reading off the panel is
 * how much is left in play. A locked row going quiet is the point — it drops out
 * of the set you are working on.
 *
 * Only while lock mode is on. Outside it a lock is still in force — both buttons
 * read `lockedKeys` directly, not this flag — but tinting would mean a
 * permanently marked-up panel for a state you are not currently editing.
 */
function markLocked(tweaks: Tweaking): void {
  const ns = tweaks.valuesGroup?.nameSpace as Record<string, any> | undefined;
  if (!ns) return;
  for (const k of lockTintedKeys) if (ns[k]) ns[k].lockTint = undefined;
  lockTintedKeys.clear();
  if (!tweaks.lockMode) return;
  for (const k in ns) {
    // Skip what neither button would move anyway (runtime uniforms, timeline
    // controls) — marking those would claim a lock is what is holding them.
    if (!isRandomizable(ns, k) || tweaks.lockedKeys.has(k)) continue;
    ns[k].lockTint = true;
    lockTintedKeys.add(k);
  }
}

/**
 * Lock or unlock one value key.
 *
 * Toggling is all this does. Locks are part of what the panel's SAVE writes, so
 * they go through the same bar every tweak value does — the dot appears, REVERT
 * puts them back, and nothing reaches disk until you ask (see locksDirty and
 * revertLocks, wired in via `panelActions` in Tweaking.init).
 */
function toggleLock(tweaks: Tweaking, key: string): void {
  if (!tweaks.lockedKeys.delete(key)) tweaks.lockedKeys.add(key);
}

// Snapshot of the most recent renderPanel() call — onUserEdit and the
// delegated label-click listener both fire outside the render pass (a raw
// DOM event), so they need somewhere to read the current `tweaks` from.
let currentTweaks: Tweaking | null = null;

/** If `key` already has a track on the active timeline, select it there and
 *  scroll it into view — shared by onUserEdit (slider/number edits) and the
 *  label-click listener (see wireRowLabelClick), so both paths behave the
 *  same as clicking a track's own label in the timeline window. */
function trySelectInTimeline(key: string): void {
  const tl = currentTweaks?.sketch?.snapshotTimelines.find(
    (t) => t.id === currentTweaks?.sketch?.activeSnapshotTimeline,
  );
  if (!tl || !tl.trackKeys().includes(key)) return;
  selectTrack(tl.id, key);
}

function onUserEdit(target: any, _key: string): void {
  const nsKey = propToKey.get(target);
  if (!nsKey) return;
  if (currentTweaks && document.body.classList.contains("demo-editor")) demoUniformControls.get(currentTweaks.valuesGroup)?.edited(nsKey);
  SnapshotTimeline.markUserEdit(nsKey);
  trySelectInTimeline(nsKey);
}

let rowLabelClickWired = false;

/** Clicking a uniform's label in the tweaks panel selects its track in the
 *  timeline window (if it has one) and scrolls it into view; hovering a row
 *  lights up its timeline counterpart (and vice-versa) via the shared
 *  hoverKey. The label click is the counterpart to wireRowDblClick, using the
 *  same `data-tl-key` rows are stamped with in renderTimelineRowExtras. Call
 *  once; idempotent. */
export function wireRowLabelClick(): void {
  if (rowLabelClickWired) return;
  rowLabelClickWired = true;
  document.addEventListener("click", (e) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest(".tweak_revert")) return;
    const label = target?.closest<HTMLElement>("#dev-panel .row > .label");
    const key = label?.closest<HTMLElement>(".row")?.dataset.tlKey;
    if (key) trySelectInTimeline(key);
  });

  const panel = document.getElementById("dev-panel");
  panel?.addEventListener("pointermove", (e) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>(".row[data-tl-key]");
    setHoverKey(row?.dataset.tlKey ?? null);
  });
  panel?.addEventListener("pointerleave", () => setHoverKey(null));
}

// A uniform key whose panel row we want revealed once it exists in the DOM —
// set by scrollPanelToKey, consumed in renderTimelineRowExtras. Deferred
// because switching to the Values tab (below) only takes effect next render,
// so the row may not be present the instant the timeline label is clicked.
let pendingPanelScrollKey: string | null = null;

/** Reveal `key`'s row in the tweaks panel — the timeline→panel mirror of
 *  selectTrack. Switches to the Values tab (where uniform rows live) by
 *  clicking its tab button, the same way a user would, then defers the actual
 *  scroll to renderTimelineRowExtras once the row has rendered. */
export function scrollPanelToKey(key: string): void {
  pendingPanelScrollKey = key;
  const tabBtns = document.querySelectorAll<HTMLElement>("#dev-panel .tabs_row button");
  for (const btn of tabBtns) {
    if (btn.textContent?.trim() === "Values") {
      btn.click();
      break;
    }
  }
  GUI.requestRender();
}

export function renderPanel(tweaks: Tweaking): void {
  if (!tweaks.valuesGroup) return;
  currentTweaks = tweaks;

  // Populate the prop→namespace-key map every frame so the onUserEdit hook
  // can resolve which namespace key the user is editing, even for controls
  // rendered by the Values tab (GUI.Tweaks).
  const ns = tweaks.valuesGroup?.nameSpace as Record<string, any> | undefined;
  if (ns) for (const k in ns) if (ns[k]) propToKey.set(ns[k], k);
  GUI.setOnUserEdit(onUserEdit);
  // Colours route around tweaks' own hook (see setOnColorEdit), so they need
  // their own line into the same place — without it a colour edit is never
  // marked, and AUTO-ADD / ADD skip colour tracks entirely.
  setOnColorEdit((prop) => onUserEdit(prop, ""));
  // Registered unconditionally: the library builds each row's lock button once
  // and keeps it, and `lock_mode` below is what decides whether it is visible.
  GUI.setOnLockToggle((key) => toggleLock(tweaks, key));

  markTimelineControlled(tweaks);
  markLocked(tweaks);
  document
    .getElementById("dev-panel")
    ?.classList.toggle("lock_mode", tweaks.lockMode);
  GUI.SetParent("dev-panel");
  if (!GUI.BeginPanel("")) return;

  GUI.BeginGroup("dev_panel_dock", "div.row.panel_bar.panel_header");
  const panelCollapsed = document.getElementById("dev-panel")?.classList.contains("collapsed") === true;
  if (GUI.ButtonInput(`<{${panelCollapsed ? "arrowDown" : "arrowUp"}}>::.width_1.dev-panel-collapse-button[title=${panelCollapsed ? "Expand" : "Collapse"} tweaks panel]`)) {
    document.getElementById("dev-panel")?.dispatchEvent(new Event("dev-panel-collapse-toggle"));
  }
  if (GUI.ButtonInput("<{floating}>::.width_1.dev-panel-dock-button[title=Dock or float tweaks panel]")) {
    document.getElementById("dev-panel")?.dispatchEvent(new Event("dev-panel-dock-toggle"));
  }
  GUI.EndGroup("dev_panel_dock");

  renderPresetsGroup(tweaks);
  const debugTools = debugToolsEnabled();
  GUI.BeginTabs(debugTools ? "settings_tabs" : "demo_settings_tabs");
  const showValues = GUI.Tab("Values");
  const showPasses = !document.body.classList.contains("hide-passes") && GUI.Tab("Passes");
  const showDebug = debugTools && GUI.Tab("Debug");
  const showHelp = false;//GUI.Tab("Help");
  GUI.EndTabs();

  const tabName = showValues ? "Values" : showPasses ? "Passes" : showDebug ? "Debug" : "Help";
  saveTabScroll(tweaks, tabName);
  tweaks.activeTab = tabName;
  const graph = document.getElementById("function-graph");
  if (graph) graph.hidden = !showDebug;

  GUI.BeginScrollSection("tweaks_scroll");
  if (showValues) {
    const group = visibleValuesGroup(tweaks);
    renderRandomControls(tweaks, group);
    const uniformNamespace = (group?.nameSpace ?? {}) as Record<string, any>;
    const hasUniforms = Object.values(uniformNamespace).some((prop) => prop?.used !== false);
    if (!hasUniforms) {
      GUI.Label(debugTools ? "No uniforms in this shader. Add a uniform in the code." : "No uniforms in this shader.");
      if (debugTools && GUI.ButtonInput("Add a uniform in the code::width_3")) {
        document.getElementById("code-editor-button")?.click();
      }
    } else {
      renderFolders(group, group === tweaks.valuesGroup ? tweaks.valueFolders : tweaks.valueFolders.filter(folder => group.hasKeys(folder)));
    }
  }
  if (showPasses) renderFolders(tweaks.passesGroup, tweaks.passFolders);
  if (showDebug) renderDebugTab(tweaks);
  if (showHelp) {
    GUI.Label("Declaring uniforms");
    GUI.Label("Add values to the panel");
    GUI.Label("Using a comment");
    GUI.Label("// default [ minimum, maximum ]");
    GUI.Label("uniform float myVariable; 0.5 [0.0, 2.0]");
    GUI.Label("Uniforms declared in shader.frag appear as controls in the Values tab.");
  }
  GUI.TweaksStatusBar(tweaks.valuesGroup);
  GUI.EndScrollSection();
  if (showValues) {
    renderTimelineRowExtras(tweaks);
    renderDemoKeyframes(tweaks);
  }
  if (showPasses) decoratePassResolutions(tweaks);

  if (debugTools) renderWatched(tweaks);
  restoreTabScroll(tweaks, tabName);
  if (debugTools) reconcileWatchToggles(tweaks);
  syncAutoRuntimeUniforms(tweaks);
}

function saveTabScroll(tweaks: Tweaking, tabName: string): void {
  if (!tweaks.activeTab || tweaks.activeTab === tabName) return;
  const el = document.querySelector("#dev-panel .panel_scroll") as HTMLElement | null;
  if (el) tweaks.tabScrollPos.set(tweaks.activeTab, el.scrollTop);
}

function restoreTabScroll(tweaks: Tweaking, tabName: string): void {
  const scrollEl = document.querySelector("#dev-panel .panel_scroll") as HTMLElement | null;
  if (!scrollEl) return;
  tweaks.scrollEl = scrollEl;
  if (!tweaks.scrollInited) {
    tweaks.scrollInited = true;
    for (const t of ["Values", "Passes", "Debug"]) {
      const v = localStorage.getItem(`gui_scroll_${t}`);
      if (v) tweaks.tabScrollPos.set(t, parseInt(v, 10));
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    scrollEl.addEventListener("scroll", () => {
      tweaks.tabScrollPos.set(tweaks.activeTab, scrollEl.scrollTop);
      clearTimeout(timer);
      timer = setTimeout(() => {
        localStorage.setItem(
          `gui_scroll_${tweaks.activeTab}`,
          String(scrollEl.scrollTop),
        );
      }, 150);
    });
  }
  if (tweaks.scrollRestoredTab !== tabName) {
    tweaks.scrollRestoredTab = tabName;
    const saved = tweaks.tabScrollPos.get(tabName);
    if (saved !== undefined) {
      requestAnimationFrame(() => {
        scrollEl.scrollTop = saved;
      });
    }
  }
}

function reconcileWatchToggles(tweaks: Tweaking): void {
  for (const key of Object.keys(tweaks.watchState)) {
    const watched = !!tweaks.watchState[key];
    if (watched === tweaks.watchedKeys.has(key)) continue;
    if (watched) tweaks.watchedKeys.add(key);
    else tweaks.watchedKeys.delete(key);
    saveWatched(tweaks);
  }
}

function renderDemoKeyframes(tweaks: Tweaking): void {
  if (!document.body.classList.contains("demo-editor")) return;
  const controls = demoUniformControls.get(tweaks.valuesGroup);
  if (!controls) return;
  const supported = demoKeyframeKeys(tweaks.valuesGroup);
  for (const row of document.querySelectorAll<HTMLElement>("#dev-panel [data-tweak-key]")) {
    const key = row.dataset.tweakKey!;
    if (!supported?.has(key)) continue;
    row.classList.toggle("demo-keyframed", controls.animated(key));
    const label = row.querySelector<HTMLElement>(":scope > .label");
    if (!label) continue;
    let button = label.querySelector<HTMLButtonElement>(".tweak_keyframe");
    if (!button) {
      button = document.createElement("button");
      button.type = "button";
      button.className = "tweak_keyframe html";
      const icon = document.createElement("span");
      icon.className = "icon-label";
      icon.dataset.icon = "keyframe";
      button.append(icon);
      button.onpointerenter = () => GUI.requestRender();
      button.onpointerleave = () => GUI.requestRender();
      button.onfocus = () => GUI.requestRender();
      button.onblur = () => GUI.requestRender();
      label.onpointerleave = () => GUI.requestRender();
      button.onpointerdown = event => { event.preventDefault(); event.stopPropagation(); };
      button.onclick = event => {
        event.preventDefault();
        event.stopPropagation();
        const current = demoUniformControls.get(tweaks.valuesGroup);
        const uniform = row.dataset.tweakKey!;
        if (current?.editable()) {
          if (current.active(uniform) && !current.pending(uniform)) current.toggle(uniform);
          else current.add(uniform);
        }
        GUI.requestRender();
      };
      label.prepend(button);
    }
    const active = controls.active(key);
    const editable = controls.editable();
    button.classList.toggle("active", active);
    button.disabled = !editable;
    button.title = editable ? active ? controls.pending(key) ? "Set Keyframe" : "Delete Keyframe" : "Add Keyframe" : active ? "Keyframe" : "";
    button.setAttribute("aria-label", button.title);
    button.setAttribute("aria-pressed", String(active));
    let reminder = label.querySelector<HTMLButtonElement>(".demo-keyframe-reminder");
    const changed = controls.pending(key);
    const pending = controls.editable() && !controls.autoAdd && changed;
    const hovered = button.matches(":hover, :focus-visible") || reminder?.matches(":hover, :focus-visible");
    const visible = editable ? active || pending || !!hovered : active;
    if (visible && !reminder) {
      reminder = document.createElement("button");
      reminder.type = "button";
      reminder.className = "demo-keyframe-reminder html";
      reminder.popover = "manual";
      const caption = document.createElement("span");
      reminder.append(caption);
      reminder.onpointerenter = () => GUI.requestRender();
      reminder.onpointerleave = () => GUI.requestRender();
      reminder.onfocus = () => GUI.requestRender();
      reminder.onblur = () => GUI.requestRender();
      reminder.onpointerdown = event => { event.preventDefault(); event.stopPropagation(); };
      reminder.onclick = event => {
        event.preventDefault();
        event.stopPropagation();
        const current = demoUniformControls.get(tweaks.valuesGroup);
        const uniform = row.dataset.tweakKey!;
        if (current?.editable()) {
          if (current.active(uniform) && !current.pending(uniform)) current.toggle(uniform);
          else current.add(uniform);
        }
        if (!current?.editable()) return;
        reminder?.hidePopover();
        GUI.requestRender();
      };
      label.append(reminder);
    }
    if (reminder) {
      reminder.disabled = !editable;
      const removing = editable && active && !changed && !!hovered;
      reminder.classList.toggle("demo-keyframe-current", active && (!editable || !changed));
      reminder.classList.toggle("demo-keyframe-delete", removing);
      reminder.querySelector("span")!.textContent = !editable ? "Keyframe" : removing ? "− Del Keyframe" : active ? changed ? "+ Set Keyframe" : "Keyframe" : "+ Add Keyframe";
    }
    if (reminder && visible !== reminder.matches(":popover-open")) {
      if (visible) reminder.showPopover();
      else reminder.hidePopover();
    }
  }
  GUI.BeginGroup("demo_auto_keyframes", "div.demo-auto-keyframes[hidden]");
  GUI.Checkbox(controls, "autoAdd::Auto add keyframes");
  GUI.EndGroup();
}

function renderFolders(group: TweakGroup, folders: string[]): void {
  for (const folder of folders) {
    if (
      document.body.classList.contains("timelines-disabled") &&
      folder.startsWith("Timeline: ")
    ) continue;
    GUI.TweaksFolder(folder, true);
    GUI.Tweaks(group, folder);
    GUI.EndTweaksFolder();
  }
}

/** Show each pass's final device-pixel resolution (base × downsample) in its
 *  Passes-tab folder header. This is done by decorating the already-rendered
 *  header DOM in place — NOT by changing the folder's GUI label — so the folder
 *  widget (and the downsample slider inside it) is never recreated. Baking the
 *  resolution into the label churns the widget id every frame the size changes,
 *  which tears down the slider mid-drag and breaks the input. It also keeps the
 *  resolution out of the persisted group keys / preset JSON. */
function decoratePassResolutions(tweaks: Tweaking): void {
  const panel = document.getElementById("dev-panel");
  if (!panel) return;
  const canvas = tweaks.canvas;

  const sizeByLabel = new Map<string, string>();
  for (const p of canvas.getPasses()) {
    const { width, height } = canvas.passPixelSize(p.key);
    sizeByLabel.set(p.label, `${width}×${height}`);
  }

  // Folder headers are the only buttons inside `.header_row`; match each to its
  // pass by the header text (captured once into a data attribute so our own
  // appended resolution span can't corrupt the match on later frames).
  const buttons = panel.querySelectorAll<HTMLElement>(".header_row button");
  buttons.forEach((btn) => {
    let label = btn.dataset.passLabel;
    if (label === undefined) {
      const text = btn.textContent?.trim() ?? "";
      if (!sizeByLabel.has(text)) return;
      label = text;
      btn.dataset.passLabel = label;
    }
    const size = sizeByLabel.get(label);
    if (size === undefined) return;

    let span = btn.querySelector<HTMLElement>(".pass_res");
    if (!span) {
      span = document.createElement("span");
      span.className = "pass_res";
      // Sit just after the pass name (not flushed right) so it doesn't collide
      // with the folder's unsaved/edited dot at the far right of the header.
      span.className = "gui-value-indicator";
      btn.appendChild(span);
    }
    if (span.textContent !== size) span.textContent = size;
  });
}

/** The same folder-prefix match `renderTweakGroup` (thirdparty/tweaks/gui.js)
 *  uses to decide which keys belong to a given `GUI.Tweaks(group, folder)`
 *  call — duplicated here because that match isn't otherwise observable from
 *  outside the library (see {@link renderTimelineRowExtras}). */
function matchesFolder(propFolder: string, filter: string): boolean {
  const filterLen = filter.length;
  return propFolder.startsWith(filter) && (propFolder.length === filterLen || propFolder.charCodeAt(filterLen) === 32);
}

/** Two bolt-ons for every plain numeric uniform row in the Values tab —
 *  label, revert-dot, slider, number — active whenever a timeline is open:
 *  1. `data-tl-key` stamped on the row (every capturable numeric key, tracked
 *     or not) so the label-click listener (wireRowLabelClick) can resolve a
 *     click back to its namespace key without needing the library's own
 *     internals.
 *  2. A diamond "add keyframe" button appended after the number input (only
 *     for keys the active timeline can actually capture), so a uniform can be
 *     pinned into a keyframe at the playhead without leaving the Values tab.
 *
 *  `GUI.Tweaks()` is a black-box thirdparty renderer with no per-row
 *  extension point, so this runs as a second pass right after it, redirecting
 *  into each row via `GUI.SetParent` (which adopts a real DOM element by id —
 *  see gui.js's SetParent/getOrCreateWidget) instead of building rows itself.
 *  Row↔key correspondence isn't exposed by the library either, so it's
 *  reconstructed: walk `tweaks.valueFolders` and `group.keys` with the same
 *  folder-match predicate the library used to build the rows, in the same
 *  order, then zip that list 1:1 against the just-rendered `.row` elements in
 *  DOM order. Every pairing is verified against the row's visible label text
 *  (the library sets it straight from the key's leaf — the part after the
 *  last " / ") before either bolt-on is applied; any mismatch — a structural
 *  assumption broken by a future library change — aborts the whole pass
 *  rather than risk wiring either one to the wrong uniform. */
function renderTimelineRowExtras(tweaks: Tweaking): void {
  if (document.body.classList.contains("timelines-disabled")) return;
  const group = tweaks.valuesGroup;
  if (!group) return;
  const tl = tweaks.sketch?.snapshotTimelines.find((t) => t.id === tweaks.sketch?.activeSnapshotTimeline);
  if (!tl) return;

  const scrollEl = document.querySelector("#dev-panel .panel_scroll");
  if (!scrollEl) return;
  // Scoped to plain numeric rows (slider + number, `.row.number_row` — the
  // Float/Int/Num tweak types) — the layout the button is meant for, and the
  // only row shape guaranteed to be one flat top-level `.row` per key. Other
  // types (Color/Select/texture) render as multi-row compound groups with no
  // single label carrying the key's leaf name, so they're left alone rather
  // than risk a wrong pairing.
  const rows = [...scrollEl.querySelectorAll<HTMLElement>(".row.number_row")];
  if (rows.length === 0) return;

  const ns = group.nameSpace as Record<string, any>;
  const orderedKeys: string[] = [];
  for (const folder of tweaks.valueFolders) {
    for (const key of group.keys) {
      const prop = ns[key];
      if (prop?.used && typeof prop.value === "number" && matchesFolder(prop.folder ?? "", folder)) orderedKeys.push(key);
    }
  }
  if (orderedKeys.length !== rows.length) return;

  const hovered = getHoverKey();
  for (let i = 0; i < rows.length; i++) {
    const key = orderedKeys[i];
    const leaf = key.slice(key.lastIndexOf(" / ") + 3);
    const label = rows[i].querySelector(".label");
    if (label?.textContent?.trim() !== leaf) return;

    rows[i].dataset.tlKey = key;
    // Cross-panel hover: light up this row when its uniform is hovered on
    // either side (see hoverKey in timelineWindow.ts).
    rows[i].classList.toggle("tl-xhover", key === hovered);

    if (!tl.isCapturable(ns, key) || !rows[i].id) continue;
    GUI.SetParent(rows[i].id);
    if (GUI.ButtonInput('<{dot}>::.tl-keyframe-btn.width_1[title=Add a keyframe of this uniform at the playhead]')) {
      tl.captureKey(group, key);
    }
    GUI.PopParent();
  }

  // A pending timeline→panel reveal (scrollPanelToKey) can only complete once
  // the target row actually exists in the DOM — which, if the Values tab was
  // just switched on, is this render. Now that data-tl-key is stamped, resolve
  // it: scroll the panel's scroll container (only that one — not via
  // scrollIntoView, which would also yank the timeline's list) and clear it.
  if (pendingPanelScrollKey) {
    const row = rows.find((r) => r.dataset.tlKey === pendingPanelScrollKey);
    if (row) {
      scrollRowIntoView(scrollEl as HTMLElement, row);
      pendingPanelScrollKey = null;
    }
  }
}

/** Shared by the panel (uniform rows) and the timeline keyframe editor
 *  (keyframe override rows) — one control renderer for "a scalar value with
 *  optional range metadata", bound to whatever target object holds it.
 *  Returns true if any control was interacted with this frame. */
export function renderUniformControls(
  target: Record<string, any>,
  key: string,
  prop?: any,
): boolean {
  const isNum = typeof target[key] === "number";
  if (isNum && prop) {
    const active1 = GUI.SliderInput(target, key, prop.n1 ?? 0, prop.n2 ?? 1, prop.n3 ?? 0.001);
    const active2 = GUI.NumberInput(target, key, prop.n1 ?? 0, prop.n2 ?? 1, prop.n3 ?? 0.001);
    return active1 || active2;
  } else if (isNum) {
    return GUI.NumberInput(target, key + "::.width_4");
  }
  return false;
}

let rowDblClickWired = false;

/** Double-clicking anywhere in a tweak row triggers that row's keyframe-dot
 *  button (renderKeyframeBtn), so you don't have to aim for the tiny dot.
 *  Pure event delegation over the existing button — no-ops on rows with no
 *  button (i.e. no active timeline), so it never needs its own active-timeline
 *  check. Call once; idempotent. */
export function wireRowDblClick(): void {
  if (rowDblClickWired) return;
  rowDblClickWired = true;
  document.addEventListener("dblclick", (e) => {
    const target = e.target as HTMLElement | null;
    const row = target?.closest<HTMLElement>("#dev-panel .row");
    if (!row) return;
    const btn = row.querySelector<HTMLButtonElement>(".tl-keyframe-btn");
    if (!btn) return;
    e.preventDefault();
    btn.click();
  });
}

/** Show a keyframe‑dot button next to every uniform whenever a timeline is
 *  active — including ones with no keyframes yet. Deliberately NOT gated on
 *  `timelineControlled` (see markTimelineControlled): that flag only covers
 *  tl.trackKeys(), i.e. keys that *already* have a keyframe, which would hide
 *  this button for exactly the "no keyframes yet" case captureKey's time-0
 *  pin exists to handle. Clicking it captures the current value as a
 *  keyframe at the playhead (and at time 0 if this is the first one). */
function renderKeyframeBtn(tweaks: Tweaking, key: string): void {
  const tl = tweaks.sketch?.snapshotTimelines.find(
    (t) => t.id === tweaks.sketch?.activeSnapshotTimeline,
  );
  if (!tl) return;
  const ns = tweaks.valuesGroup?.nameSpace as Record<string, any> | undefined;
  // Skip a timeline's own runtime controls (t, applied, playing) — keyframing
  // the playhead or its own play state makes no sense and isCapturable()
  // would silently reject the capture anyway.
  if (!ns || !tl.isCapturable(ns, key)) return;
  if (GUI.ButtonInput('<{dot}>::.tl-keyframe-btn.width_1[title=Add a keyframe of this uniform at the playhead]')) {
    tl.captureKey(tweaks.valuesGroup!, key);
  }
}

function renderUniformContent(
  tweaks: Tweaking,
  key: string,
  label: string,
  display: string,
): void {
  const ns = tweaks.valuesGroup?.nameSpace as Record<string, any> | undefined;
  const prop = ns?.[key];
  if (!prop) return;
  // Checkbox pushUpdate writes true/false — normalise to 0/1.
  if (typeof prop.value === "boolean") prop.value = prop.value ? 1 : 0;

  if (typeof prop.value === "number") {
    // Keep the debug plot target in sync for value-history tracking.
    let dptarget = tweaks.debugPlotTargets.get(key);
    if (!dptarget) {
      dptarget = {} as Record<string, any>;
      tweaks.debugPlotTargets.set(key, dptarget);
    }
    dptarget[label] = prop.value;
    dptarget.value = prop.value;

    GUI.Label(display);
    if (tweaks.sketch.debugToggleNames.has(label)) {
      GUI.CheckboxInput(prop, "value");
      prop.value = prop.value ? 1 : 0;
    } else {
      renderUniformControls(prop, "value", prop);
      renderKeyframeBtn(tweaks, key);
    }
  } else {
    GUI.Label(`${display} = ${String(prop.value)}`);
    renderKeyframeBtn(tweaks, key);
  }
  GUI.WatchToggle(tweaks.watchState, key);
}

function renderFnContent(tweaks: Tweaking, key: string): void {
  let target = tweaks.debugFuncTargets.get(key);
  if (!target) {
    target = {} as Record<string, any>;
    tweaks.debugFuncTargets.set(key, target);
  }
  const pixels = tweaks.canvas.renderDebugFunction(key, 128, 128);
  if (pixels) {
    target[key] = {
      data: pixels,
      width: 128,
      height: 128,
      version: performance.now(),
    };
  }
  GUI.Function(target, key, 128, 128);
  GUI.WatchToggle(tweaks.watchState, key);
}

function renderBtnContent(
  tweaks: Tweaking,
  key: string,
  label: string,
  callback: () => void,
): void {
  if (GUI.ButtonInput(label)) callback();
  GUI.WatchToggle(tweaks.watchState, key);
}

function renderDebugTab(tweaks: Tweaking): void {
  tweaks.debugRenderFn?.();
  renderDebugPassResolutions(tweaks);

  const ns = tweaks.valuesGroup?.nameSpace as Record<string, any> | undefined;
  const rKeys = runtimeKeys(tweaks).filter(
    (key) =>
      !document.body.classList.contains("timelines-disabled") ||
      !ns?.[key]?.isTimeline,
  );
  const debugFloatKeys = rKeys.filter((k) => k.startsWith("Debug / "));
  const otherRuntimeKeys = rKeys.filter((k) => !k.startsWith("Debug / "));
  const hasDebugFloats = debugFloatKeys.length > 0;
  const hasRuntime = otherRuntimeKeys.length > 0;
  const hasDynamic = tweaks.dynamicUniforms.size > 0;
  const hasFunctions = tweaks.debugFunctions.length > 0;
  const hasButtons = tweaks.sketch.debugButtons.length > 0;
  if (!hasDebugFloats && !hasRuntime && !hasDynamic && !hasFunctions && !hasButtons) {
    // GUI.Label("No uniforms or debug functions in this sketch.");
    // Not a return: the built-ins below are the library's own, so they are
    // worth seeing precisely when the sketch declares nothing of its own.
  }

  if (hasDebugFloats) {
    GUI.Header("Debug");
    for (const key of debugFloatKeys) {
      const label = key.split(" / ")[1] ?? key;
      const display = (tweaks.watchedKeys.has(key) ? "• " : "") + label;
      GUI.BeginGroup("dbg_debug_" + key, "div.row");
      renderUniformContent(tweaks, key, label, display);
      GUI.EndGroup();
    }
  }

  if (hasRuntime) {
    GUI.Header("Runtime");
    for (const key of otherRuntimeKeys) {
      const label = key.split(" / ")[1] ?? key;
      const display = (tweaks.watchedKeys.has(key) ? "• " : "") + label;
      GUI.BeginGroup("dbg_row_" + key, "div.row");
      renderUniformContent(tweaks, key, label, display);
      GUI.EndGroup();
    }
  }
  renderBuiltinUniforms(tweaks);
  renderPointTests(tweaks);

  if (hasDynamic) {
    GUI.Label("Dynamic uniforms (shader-driven, read-only):");
    for (const name of tweaks.dynamicUniforms.keys()) GUI.Label(`  • ${name}`);
  }
  if (hasFunctions) {
    GUI.Header("Shader Functions");
    for (const fn of tweaks.debugFunctions) {
      if (!fn.name) continue;
      GUI.BeginGroup("dbg_fn_" + fn.name, "div.row");
      renderFnContent(tweaks, fn.name);
      GUI.EndGroup();
    }
  }
  if (hasButtons) {
    GUI.Header("Actions");
    for (const entry of tweaks.sketch.debugButtons) {
      if (Array.isArray(entry)) {
        GUI.BeginGroup("dbg_grp_" + entry.map((b) => b.label).join("_"), "div.row");
        for (const btn of entry) {
          const key = "btn / " + btn.label;
          const display = (tweaks.watchedKeys.has(key) ? "• " : "") + btn.label;
          renderBtnContent(tweaks, key, display, btn.callback);
        }
        GUI.EndGroup();
      } else {
        GUI.BeginGroup("dbg_btn_" + entry.label, "div.row");
        const key = "btn / " + entry.label;
        const display = (tweaks.watchedKeys.has(key) ? "• " : "") + entry.label;
        renderBtnContent(tweaks, key, display, entry.callback);
        GUI.EndGroup();
      }
    }
  }
}

function renderPointTests(tweaks: Tweaking): void {
  const probe = tweaks.pointProbe;
  if (!probe) return;
  const escape = (value: string) => value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!);
  GUI.Header("Point tests");
  GUI.Html("p.point-tests-help", "Test under the cursor with //point [expression] //circle //line //ray");
  for (const [index, test] of probe.tests.entries()) {
    GUI.BeginGroup(`dbg_point_${index}`, "div.col.point-test");
    GUI.BeginGroup(`dbg_point_row_${index}`, "div.row.point-test-row");
    GUI.Html(`span.point-test-label.${test.color}`, escape(`${test.reference?.line ?? "?"}: ${test.label}`));
    const pinning = probe.pinning === test.key;
    const action = test.pinned ? "Unpin" : pinning ? "Cancel" : "Pin";
    if (GUI.ButtonInput(`Select::.width_3.point-test-select${!test.reference || test.busy ? "[disabled]" : ""}`) && test.reference && !test.busy) probe.selectPoint(test.key);
    if (GUI.ButtonInput(`${action}::.width_3.point-test-pin${!test.reference || test.busy ? "[disabled]" : ""}`) && test.reference && !test.busy) probe.togglePin(test.key);
    GUI.EndGroup();
    if (pinning) GUI.Html("p.point-test-status", "Click on the canvas to pin.");
    if (test.error) GUI.Html("p.point-test-error", escape(test.error));
    GUI.EndGroup();
  }
}

function renderDebugPassResolutions(tweaks: Tweaking): void {
  const passes = tweaks.canvas.getPasses();
  if (passes.length === 0) return;
  GUI.Header("Pass resolutions");
  for (const pass of passes) {
    const size = tweaks.canvas.passPixelSize(pass.key);
    GUI.BeginGroup("dbg_pass_resolution_" + pass.key, "div.row");
    GUI.Label(pass.label);
    GUI.Label(`${size.width}×${size.height}`);
    GUI.EndGroup();
  }
}

/** Format a built-in's value the way a shader author reads it: whole pixels for
 *  sizes, three decimals otherwise. Trailing zeros are dropped so a vec4 of
 *  zeros stays inside the panel's width instead of being clipped mid-number. */
function formatBuiltin(name: string, values: readonly number[]): string {
  const whole = name === "u_resolution";
  const parts = values.map((v) =>
    whole ? String(Math.round(v)) : String(Number(v.toFixed(3))),
  );
  return parts.length > 1 ? `(${parts.join(", ")})` : parts[0];
}

/**
 * The uniforms the library itself drives — u_time, u_mouse and friends. They
 * are read-only here: the engine rewrites them every frame, so an editable
 * control would be overwritten between one frame and the next. Seeing their
 * live values is the point, and until now the only way to know what a sketch
 * was actually receiving was to render it.
 *
 * Only the ones the running shader was actually given appear; a built-in the
 * shader never declares is never applied, and listing it would suggest the
 * sketch could read it when it cannot.
 */
const builtinInputExpanded = new Map<string, boolean>();

function renderBuiltinUniforms(tweaks: Tweaking): void {
  const present: Array<[string, readonly number[]]> = [];
  for (const name of BUILTIN_UNIFORMS) {
    const values = tweaks.canvas?.getUniformValue(name);
    if (values) present.push([name, values]);
  }
  if (!present.length && !tweaks.canvas?.interaction) return;

  GUI.Header("Built-ins");
  for (const [name, values] of present) {
    GUI.BeginGroup("dbg_builtin_" + name, "div.row");
    GUI.Label(name);
    GUI.Label(formatBuiltin(name, values));
    GUI.EndGroup();
  }
  const frame = tweaks.canvas?.interaction?.frame;
  if (!frame) return;
  const states = new Map(frame);
  for (const [name, labels] of [["u_keyboard", [...KEY_CODES.map(keyConstant), "KEY_ANY"]], ["u_mouseButtons", ["MOUSE_LEFT", "MOUSE_MIDDLE", "MOUSE_RIGHT", "MOUSE_BACK", "MOUSE_FORWARD", "MOUSE_ANY"]]] as const) {
    const entries = name === "u_keyboard" ? tweaks.canvas!.interaction!.keyboard : tweaks.canvas!.interaction!.mouse;
    const storageKey = `debug-input-expanded:${name}`;
    if (!builtinInputExpanded.has(name)) {
      let saved = false;
      try {
        saved = localStorage.getItem(storageKey) === "true";
      } catch {}
      builtinInputExpanded.set(name, saved);
    }
    let expanded = builtinInputExpanded.get(name)!;
    const heldCount = entries.slice(0, -1).filter(entry => entry.pressed).length;
    GUI.BeginGroup("dbg_builtin_" + name, "div.row");
    GUI.BeginGroup("dbg_builtin_name_" + name, "div.width_label");
    const nameClicked = GUI.Label(`${expanded ? "\u25be" : "\u25b8"} ${name}`);
    GUI.EndGroup();
    if (GUI.Label(`(${heldCount}) Click to ${expanded ? "Collapse" : "Expand"}::[aria-expanded=${expanded}][aria-label=${expanded ? "Collapse" : "Expand"} ${name}][title=Click to ${expanded ? "Collapse" : "Expand"}]`) || nameClicked) {
      expanded = !expanded;
      builtinInputExpanded.set(name, expanded);
      try {
        localStorage.setItem(storageKey, String(expanded));
      } catch {}
    }
    GUI.EndGroup();
    if (!expanded) continue;
    GUI.BeginGroup("dbg_builtin_contents_" + name, "div.col.debug-input-content");
    GUI.BeginGroup("dbg_builtin_fields_" + name, "div.row.debug-input-fields");
    GUI.Label(`(pressed, timeSincePressed, timeSinceReleased, pressedThisFrame, releasedThisFrame${name === "u_mouseButtons" ? ", cancelled" : ""})::.width_full`);
    GUI.EndGroup();
    let visible = false;
    const latest = entries.reduce((best, entry, i) => entry.since > (entries[best]?.since ?? 0) ? i : best, -1);
    labels.forEach((label, i) => {
      const prefix = `${name}[${i}]`;
      const pressed = states.get(prefix + ".pressed")?.[0] ?? 0;
      const timeSincePressed = states.get(prefix + ".timeSincePressed")?.[0] ?? -1;
      const timeSinceReleased = states.get(prefix + ".timeSinceReleased")?.[0] ?? -1;
      if (!pressed && (timeSincePressed < 0 || (i !== latest && i !== labels.length - 1))) return;
      visible = true;
      GUI.BeginGroup("dbg_" + prefix, "div.row");
      GUI.Label(label);
      const pressedThisFrame = states.get(prefix + ".pressedThisFrame")?.[0] ?? 0;
      const releasedThisFrame = states.get(prefix + ".releasedThisFrame")?.[0] ?? 0;
      const cancelled = states.get(prefix + ".cancelled")?.[0] ?? 0;
      const values = [pressed, Number(timeSincePressed.toFixed(3)), Number(timeSinceReleased.toFixed(3)), pressedThisFrame, releasedThisFrame];
      if (name === "u_mouseButtons") values.push(cancelled);
      GUI.Label(`(${values.join(",")})`);
      GUI.EndGroup();
    });
    if (!visible) GUI.Label("No input yet");
    GUI.EndGroup();
  }
}

export function renderDebugControls(tweaks: Tweaking, canvas: ShaderCanvas): void {
  if (document.body.classList.contains("debug-view-options-disabled")) {
    canvas.debugView = 0;
    canvas.showDebugThumbnails = false;
    return;
  }
  const views = canvas.getDebugViews();
  const options = tweaks.debugViewOptions;
  for (const k in options) if (!views.some((v) => v.label === k)) delete options[k];
  for (const v of views) options[v.label] = v.label;

  const currentLabel = views.find((v) => v.mode === canvas.debugView)?.label ?? "";
  const viewRef = GUI.Ref("debugView", currentLabel);
  if (GUI.Select(viewRef, "Debug View", options)) {
    const sel = views.find((v) => v.label === viewRef());
    if (sel) canvas.debugView = sel.mode;
  } else if (viewRef() !== currentLabel) {
    viewRef(currentLabel);
  }

  const overlayRef = GUI.Ref("showThumbnails", canvas.showDebugThumbnails);
  GUI.Checkbox(overlayRef, "Overlay");
  canvas.showDebugThumbnails = !!overlayRef();
}

function renderWatched(tweaks: Tweaking): void {
  if (tweaks.watchedKeys.size === 0) return;
  GUI.VSpace();
  GUI.BeginGroup("watched_footer", "div.col.watched_footer");
  const ns = tweaks.valuesGroup?.nameSpace as Record<string, any> | undefined;

  const watchedBtns: Array<{ key: string; btn: import("../Experiment").DebugButtonDef }> = [];
  for (const key of tweaks.watchedKeys) {
    if (!key.startsWith("btn / ")) continue;
    const label = key.split(" / ")[1] ?? key;
    const btn = tweaks.sketch.debugButtons.find(
      (b): b is import("../Experiment").DebugButtonDef => !Array.isArray(b) && b.label === label,
    );
    if (btn) watchedBtns.push({ key, btn });
  }
  for (let i = 0; i < watchedBtns.length; i += 4) {
    const batch = watchedBtns.slice(i, i + 4);
    GUI.BeginGroup("watch_btn_batch_" + Math.floor(i / 4), "div.row");
    for (const { key, btn } of batch) renderBtnContent(tweaks, key, btn.label, btn.callback);
    GUI.EndGroup();
  }

  for (const key of tweaks.watchedKeys) {
    if (key.startsWith("btn / ")) continue;
    const label = key.split(" / ")[1] ?? key;
    if (
      document.body.classList.contains("timelines-disabled") &&
      ns?.[key]?.isTimeline
    ) continue;
    if (ns && key in ns) {
      GUI.BeginGroup("watch_row_" + key, "div.row");
      renderUniformContent(tweaks, key, label, label);
      GUI.EndGroup();
      continue;
    }
    if (tweaks.debugFunctions.some((f) => f.name === key)) {
      GUI.BeginGroup("watch_row_" + key, "div.row");
      renderFnContent(tweaks, key);
      GUI.EndGroup();
    }
  }
  GUI.EndGroup();
}

export function renderPresetsGroup(tweaks: Tweaking): void {
  const hideVariations = document.body.classList.contains("hide-variations");
  const keys = Object.keys(getVersions(tweaks));

  if (!hideVariations) {
    GUI.BeginGroup("preset_bar", "div.row.panel_bar");
    GUI.Label("Variation::");

  renderRefSelector("preset_version", {
    target: tweaks,
    activeKey: "presetVersion",
    ids: keys,
    sizeClass: "width_3",
    onChange: (key) => switchVariation(tweaks, key),
  });

  if (GUI.ButtonInput("<{plus}>::width_1[title=Save current as a new variation]")) {
    newVariationAction(tweaks);
  }
  const canDelete = keys.length > 1;
  if (
    GUI.ButtonInput(
      canDelete
        ? "<{close}>::width_1[title=Delete variation]"
        : "<{close}>::[disabled].width_1[title=Delete variation]",
    ) &&
    canDelete
  ) {
    deleteVariationAction(tweaks);
  }

  const isMain = tweaks.presetVersion === tweaks.mainVariation;
  if (
    GUI.ButtonInput(
      isMain
        ? "M::width_1[disabled][title=This is the main variation, loaded on start]"
        : "M::width_1[title=Set as main: make this the variation loaded on start]",
    ) &&
    !isMain
  ) {
    setAsMain(tweaks);
  }
    GUI.EndGroup();
  }

  if (!document.body.classList.contains("hide-tweak-actions")) GUI.PanelActions();

  // Two ways to move everything at once — see randomize.ts. Neither writes to
  // disk: they change the live values like any slider drag, so an accident is
  // undone by switching variation (or just pressing Randomize again).
  if (false) {
    GUI.BeginGroup("random_bar_legacy", "div.row");
  const hasUniforms = Object.values((tweaks.valuesGroup?.nameSpace ?? {}) as Record<string, any>)
    .some((prop) => prop?.used !== false);
  if (
    GUI.ButtonInput(
      hasUniforms
        ? "Randomize::width_2[title=Set every unlocked control to a random value in its own range, textures included]"
        : "Randomize::width_2[disabled][title=Add a uniform in the code first]",
    ) &&
    tweaks.valuesGroup
  ) {
    randomizeGroup(tweaks.valuesGroup, tweaks.lockedKeys);
  }
  if (
    GUI.ButtonInput(
      hasUniforms
        ? "Mutate::width_2[width_2][title=Nudge every unlocked control a short random distance from where it is now]"
        : "Mutate::width_2[disabled][title=Add a uniform in the code first]",
    ) &&
    tweaks.valuesGroup
  ) {
    mutateGroup(tweaks.valuesGroup, tweaks.lockedKeys);
  }
  // The third gesture in the row is not a move but a way to say which values
  // the other two may move — so it lives here rather than in a menu, next to
  // the buttons whose reach it decides.
  const lockCount = tweaks.lockedKeys.size;
  if (
    GUI.ButtonInput(
      // The label string carries the state: it is part of the widget's cache
      // key, so flipping the mode rebuilds the button with the class applied
      // (label modifiers are only read at creation) — the same mechanism
      // dirtyLabel relies on. `lock-on` rather than the library's `is_active`,
      // which its own input styling already means something by.
      `<{lock}>::${tweaks.lockMode ? ".lock-on" : ""}.lock-mode-btn.width_1[title=${
        tweaks.lockMode
          ? "Leave lock mode"
          : "Lock mode: pick which values Randomize and Mutate must leave alone"
      }${lockCount ? ` (${lockCount} locked)` : ""}]`,
    )
  ) {
    tweaks.lockMode = !tweaks.lockMode;
  }
    GUI.EndGroup();
  }

  rememberSelection(tweaks);
}

const demoValueGroups = new WeakMap<TweakGroup, { supported: ReadonlySet<string> | undefined; visible: TweakGroup }>();

function visibleValuesGroup(tweaks: Tweaking): TweakGroup {
  const group = tweaks.valuesGroup;
  if (!document.body.classList.contains("demo-editor")) return group;
  const supported = demoKeyframeKeys(group);
  const cached = demoValueGroups.get(group);
  if (cached && cached.supported === supported) return cached.visible;
  const visible = Object.create(group) as TweakGroup;
  visible.keys = group.keys.filter(key => supported?.has(key));
  visible.nameSpace = Object.fromEntries(visible.keys.map(key => [key, group.nameSpace[key]]));
  demoValueGroups.set(group, { supported, visible });
  return visible;
}

function renderRandomControls(tweaks: Tweaking, group = tweaks.valuesGroup): void {
  const hasUniforms = Object.values((group?.nameSpace ?? {}) as Record<string, any>)
    .some((prop) => prop?.used !== false);
  GUI.BeginGroup("random_bar_values", "div.row");
  if (GUI.ButtonInput(hasUniforms ? "<{restart}>Randomize::width_2" : "<{restart}>Randomize::width_2[disabled]") && hasUniforms) {
    const controls = demoUniformControls.get(tweaks.valuesGroup);
    if (controls) controls.randomize(false);
    else randomizeGroup(group, tweaks.lockedKeys);
  }
  if (GUI.ButtonInput(hasUniforms ? "<{stagger}>Mutate::width_2" : "<{stagger}>Mutate::width_2[disabled]") && hasUniforms) {
    const controls = demoUniformControls.get(tweaks.valuesGroup);
    if (controls) controls.randomize(true);
    else mutateGroup(group, tweaks.lockedKeys);
  }
  if (GUI.ButtonInput(`<{lock}>::${tweaks.lockMode ? ".lock-on" : ""}.lock-mode-btn.width_1`)) {
    tweaks.lockMode = !tweaks.lockMode;
  }
  GUI.EndGroup();
}

// Keyed by refKey, mirrors the same in-place-diffed object across renders
// (like the old `tweaks.versionList`) so GUI.SelectInput's widget cache — keyed
// on this object's identity — doesn't rebuild the <select>'s DOM every frame.
const listCache = new Map<string, Record<string, string>>();

function cachedList(refKey: string, ids: string[]): Record<string, string> {
  let list = listCache.get(refKey);
  if (!list) listCache.set(refKey, (list = {}));
  for (const k in list) if (!ids.includes(k)) delete list[k];
  for (const id of ids) list[id] = id;
  return list;
}

export interface RefSelectorProps {
  /** Object holding the active field (read and written in place). */
  target: Target;
  activeKey: string;
  ids: string[];
  onChange: (newValue: string) => void;
  sizeClass?: string;
}

export function renderRefSelector(
  refKey: string,
  { target, activeKey, ids, onChange, sizeClass = "width_4" }: RefSelectorProps,
): void {
  const list = cachedList(refKey, ids);
  const items = Object.values(list);
  const ref = GUI.Ref(`@${refKey}`, String(target[activeKey]));

  const idx = items.indexOf(String(target[activeKey]));
  const currentIdx = idx >= 0 ? idx : 0;

  if (GUI.SelectInput(ref, `::.${sizeClass}`, list)) {
    onChange(ref());
  }
  if (GUI.ButtonInput("<{chevronLeft}>::.width_1")) {
    onChange(items[(currentIdx - 1 + items.length) % items.length]);
  }
  if (GUI.ButtonInput("<{chevronRight}>::.width_1")) {
    onChange(items[(currentIdx + 1) % items.length]);
  }

  // Sync the ref to target[activeKey] *after* the read above, so a dropdown
  // pick (which lands in the ref first, via GUI's own update queue) is seen
  // by onChange before this potentially overwrites it. Covers chevron clicks
  // (which never touch the ref) and out-of-band writes to target[activeKey]
  // (e.g. loading a save) — GUI.Ref only honors its initial value once, so
  // this is the only way those reach the widget.
  if (ref() !== String(target[activeKey])) ref(String(target[activeKey]));
}
