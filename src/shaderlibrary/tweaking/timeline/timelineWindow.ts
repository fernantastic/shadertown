import { GUI } from "../../thirdparty/tweaks/tweaks/gui";
import type { Ref } from "../../thirdparty/tweaks/tweaks/gui";
import type { TweakGroup } from "../../thirdparty/tweaks/tweaks/tweaks";
import type { Tweaking } from "../Tweaking";
import { saveToFile } from "../state";
import { renderUniformControls, dirtyLabel, renderRefSelector, scrollPanelToKey } from "../gui";
import { sampleKey, addDelta, GRID, SnapshotTimeline } from "./SnapshotTimeline";
import type { SectionKeyframe, Keyframe, SectionPlayback } from "./SnapshotTimeline";
import { EASE_NAMES } from "./easing";

type NS = Record<string, any>;


const NONE = "(none)";
const EASE_DEFAULT = "(default)";
/** Object lists (value === label) so the *string* is stored on the target;
 *  an array list would store the option index instead. */
const PLAYBACK_OPTIONS: Record<string, string> = { continue: "continue", loop: "loop", stop: "stop" };
/** Stable stand-in target for the section-bands row's playback dropdown when
 *  nothing is selected — kept as one module-level object (not a fresh
 *  literal per render) so the widget's identity-keyed cache doesn't rebuild
 *  the `<select>` every frame; it's disabled anyway, so writes to it are inert. */
const NO_SECTION_PLAYBACK: { playback: SectionPlayback } = { playback: "continue" };
const EASE_OPTIONS: Record<string, string> = { [EASE_DEFAULT]: EASE_DEFAULT };
for (const n of EASE_NAMES) EASE_OPTIONS[n] = n;

/** Width of the track-name column; lanes/ruler/playhead all offset by this. */
const LABEL_W = 120;
/** Panel height when minimized to a bar (transport row only). */
const BAR_H = 42;
const MIN_SPAN = 1 / 64; // max zoom = 64x
const CURVE_SAMPLES = 64;

/** Icon glyphs for the playback marker on a section's right edge — same path
 *  data as the app's `<{forward}>`/`<{loop}>`/`<{pause}>` icons (thirdparty/
 *  tweaks/tweaks/icons.js), inlined here since sections render as raw HTML
 *  strings rather than through the icon-aware button widgets. */
const PLAYBACK_ICON_PATH: Record<SectionPlayback, string> = {
  continue: '<path d="M2.5,4 L7.5,8.5 L2.5,13 L2.5,4 Z M7.5,4 L12.5,8.5 L7.5,13 L7.5,4 Z M14.5,4 L14.5,13 L12.5,13 L12.5,4 L14.5,4 Z"/>',
  loop: '<path d="M14.0419844,6.150373 C14.4893486,6.82341116 14.75,7.63126638 14.75,8.5 C14.75,10.8472102 12.8472102,12.75 10.5,12.75 L7.99982484,12.7494633 L8,15 L4,12 L8,9 L7.99982484,11.2494633 L10.5,11.25 C12.0187831,11.25 13.25,10.0187831 13.25,8.5 C13.25,7.97428367 13.1024817,7.48302209 12.8465812,7.06535146 L14.0419844,6.150373 Z M9,2 L13,5 L9,8 L8.99982484,5.74946325 L6.5,5.75 C4.98121694,5.75 3.75,6.98121694 3.75,8.5 C3.75,9.02613927 3.8977558,9.51776833 4.15403668,9.93565645 L2.95801565,10.849627 C2.51065143,10.1765888 2.25,9.36873362 2.25,8.5 C2.25,6.15278981 4.15278981,4.25 6.5,4.25 L8.99982484,4.24946325 L9,2 Z"/>',
  stop: '<path d="M4,4 L4,13 L7,13 L7,4 L4,4 Z M10,4 L10,13 L13,13 L13,4 L10,4 Z"/>',
};
const PLAYBACK_TITLE: Record<SectionPlayback, string> = { continue: "forward", loop: "loop", stop: "pause" };

/** The playback-mode marker shown at a section band's right edge. */
function playbackIconHtml(playback: SectionPlayback): string {
  return `<div class="tl-section-playback" title="${PLAYBACK_TITLE[playback]}"><svg viewBox="0 0 17 17">${PLAYBACK_ICON_PATH[playback]}</svg></div>`;
}

// Dev-only editor state (never a uniform, never serialized — plan §13)

interface View {
  start: number; // visible range start, 0..1
  span: number; // visible range width, MIN_SPAN..1
}

interface EditorState {
  recording: boolean;
  /** Whether this window is locking `tl.authoring` on for its timeline —
   *  the EDIT/EDITING toggle's persisted backing store. `tl.authoring` itself
   *  can't hold this across frames: renderTimelineWindow clears it on every
   *  timeline at the top of each frame (so only the one window can claim it),
   *  so it must be re-derived from here every frame instead (see
   *  renderTimelineWindow), same as it used to be derived from `tl.applied`. */
  editing: boolean;
  /** Synced from `tl.activeSection()` once per frame (see renderTimelineWindow)
   *  — always whichever section the playhead currently sits in, not a
   *  separately-tracked click state. */
  selectedSection: SectionKeyframe | null;
  /** Selected track marker: which uniform at which keyframe time. */
  selKey: string | null;
  selTime: number;
  view: View;
}

const editors = new Map<string, EditorState>();
function editorFor(id: string): EditorState {
  let e = editors.get(id);
  if (!e) editors.set(id, (e = { recording: false, editing: false, selectedSection: null, selKey: null, selTime: 0, view: { start: 0, span: 1 } }));
  return e;
}

/** Select `key`'s track in `tlId`'s editor and, if the timeline window is
 *  open, scroll its track list to bring that row into view — the tweaks
 *  panel calls this when a uniform's label is clicked or its value edited
 *  (see gui.ts's trySelectInTimeline), so panel and timeline stay in sync.
 *
 *  Scrolls the timeline's own `.panel_scroll` track-list container directly
 *  rather than via `Element.scrollIntoView`: that walks *every* scrollable ancestor,
 *  so it would also yank the tweaks panel's scroll (and the page) to line the
 *  row up — here we only want the timeline's uniform list to move. */
export function selectTrack(tlId: string, key: string): void {
  editorFor(tlId).selKey = key;
  GUI.requestRender();

  const scroll = document.querySelector<HTMLElement>("#timeline-panel .panel_scroll");
  if (!scroll) return;
  for (const label of scroll.querySelectorAll<HTMLElement>(".tl-track-label")) {
    if (label.title !== key) continue;
    if (label.parentElement) scrollRowIntoView(scroll, label.parentElement);
    return;
  }
}

/** Nudge `scroll` the minimum amount to bring `row` fully into its viewport
 *  (above → align top, below → align bottom, already visible → leave). Uses
 *  measured rects rather than `offsetTop`, which is relative to the nearest
 *  positioned ancestor — not necessarily the scroll container — so it stays
 *  correct regardless of where `row` sits in the descendant tree. Shared by
 *  the timeline (selectTrack) and the tweaks panel (scrollPanelToKey). */
export function scrollRowIntoView(scroll: HTMLElement, row: HTMLElement): void {
  const s = scroll.getBoundingClientRect();
  const r = row.getBoundingClientRect();
  if (r.top < s.top) scroll.scrollTop += r.top - s.top;
  else if (r.bottom > s.bottom) scroll.scrollTop += r.bottom - s.bottom;
}

// The uniform key currently hovered on *either* side (tweaks panel row or
// timeline track). Both renderers highlight their own row matching this key,
// so hovering one side lights up its counterpart on the other. gui.ts reads
// this via getHoverKey() each render to toggle its own `tl-xhover` class
// directly on existing DOM nodes — cheap, and immune to the issue below since
// it never touches innerHTML. This side (the timeline track list) does the
// same, in setHoverKey below, rather than folding hoverKey into tracksHtml's
// string (as `sel` below still does): that would make hovering trigger the
// same innerHTML-churn GUI.Html swap documented on renderBody's GUI.Html call
// — the thing responsible for the "scroll resets when I move the mouse over
// it" bug this whole hoverKey/DOM-toggle split exists to avoid.
let hoverKey: string | null = null;
export function getHoverKey(): string | null {
  return hoverKey;
}
export function setHoverKey(key: string | null): void {
  if (hoverKey === key) return;
  const prev = hoverKey;
  hoverKey = key;
  for (const track of document.querySelectorAll<HTMLElement>("#timeline-panel .tl-track[data-key]")) {
    if (track.dataset.key === prev) track.classList.remove("tl-hover");
    if (track.dataset.key === key) track.classList.add("tl-hover");
  }
  // Still needed so the tweaks panel picks up its own tl-xhover toggle.
  GUI.requestRender();
}

// Persisted scroll position of the uniform-tracks list, so it survives a
// reload. Deliberately not scoped per-timeline/experiment — like
// --sidebar-width and --timeline-height, it's a single UI-layout preference.
const TRACKS_SCROLL_KEY = "timeline_tracks_scroll";
// The element a "scroll" listener is currently attached to, and the most
// recent scrollTop seen (from either that listener or an explicit restore) —
// tracked by reference, not a one-time boolean: confirmed (while debugging)
// that the GUI.Html widget backing this element gets discarded and recreated
// at least once early on (e.g. the "No keyframes." → first real track
// transition), which silently drops any listener attached to the old node.
// Re-wiring whenever the live element differs from `wiredEl` catches that,
// and carries the last-known position over to the fresh node so it doesn't
// visibly reset to 0 when the swap happens.
let wiredEl: HTMLElement | null = null;
let lastKnownTracksScroll: number | null = null;

/** Wire the tracks list's scroll persistence and restore its saved position.
 *  Called every frame from renderBody (cheap: a reference check) since the
 *  element may not exist yet on earlier frames (no active timeline, or the
 *  window collapsed to "min") or may have been replaced (see above). */
function ensureTracksScrollWired(scrollEl: HTMLElement): void {
  if (scrollEl === wiredEl) return;
  wiredEl = scrollEl;
  if (lastKnownTracksScroll === null) {
    const stored = localStorage.getItem(TRACKS_SCROLL_KEY);
    lastKnownTracksScroll = stored !== null ? parseFloat(stored) : 0;
  }
  scrollEl.scrollTop = lastKnownTracksScroll;
  scrollEl.addEventListener("scroll", () => {
    lastKnownTracksScroll = scrollEl.scrollTop;
    localStorage.setItem(TRACKS_SCROLL_KEY, String(lastKnownTracksScroll));
  });
}

/** Bind any get/set pair as a boolean `Ref`, for toggle-button controls. */
function toggleRef(get: () => boolean, set: (v: boolean) => void): Ref {
  const r = ((v?: any) => (v === undefined ? get() : void set(!!v))) as Ref;
  r._isRef = true;
  r.value = get();
  return r;
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const xPct = (view: View, t: number) => ((t - view.start) / view.span) * 100;
const shortKey = (k: string) => k.split(" / ").pop() || k;

// Window chrome: minimize / maximize / close. Drives the shared
// `--timeline-height` CSS var (the canvas container bottom-offsets by it) and
// refits the canvas, so the sketch always adapts to the remaining space.

type Chrome = "normal" | "min" | "max" | "closed";
const CHROME_KEY = "tl_chrome";
let chrome: Chrome = (localStorage.getItem(CHROME_KEY) as Chrome) || "normal";

const ACTIVE_TL_KEY = "tl_active_timeline";
let restoredForExperimentId: string | null = null;
let lastActiveTimeline = "";
let chromeApplied = false;

// Dev-editor mix overrides (transient, session-only — like `authoring`, not
// persisted or serialized). `disabled` turns the whole snapshot system off (no
// timeline applies); `soloId` forces only that timeline's. Both beat the
// sketch's own per-frame apply() intent; disabled beats solo. Pushed onto each
// timeline's `editorApplyOverride` once per frame in renderTimelineWindow.
let disabled = false;
let soloId: string | null = null;

function normalHeight(): number {
  const stored = parseFloat(localStorage.getItem("timeline_panel_height") || "");
  return Math.max(180, isFinite(stored) ? stored : 280);
}

function chromeHeight(): number {
  if (chrome === "closed") return 0;
  if (chrome === "min") return BAR_H;
  if (chrome === "max") return Math.floor(window.innerHeight * 0.6);
  return normalHeight();
}

function varHeight(): number {
  return parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--timeline-height")) || 0;
}

/** The last Tweaking this window rendered with, so chrome can be changed from
 *  outside the render pass (see {@link openTimelineWindow}). */
let lastTweaks: Tweaking | null = null;

function applyChrome(tweaks: Tweaking | null): void {
  document.documentElement.style.setProperty("--timeline-height", `${chromeHeight()}px`);
  tweaks?.canvas?.resize();
}

/**
 * Bring the timeline window up, restoring it if it was closed or minimized.
 *
 * Choosing a timeline to edit and then finding nothing on screen is the same
 * as the button having done nothing, so opening the window is part of what
 * "edit this timeline" means. A window already open is left where it is —
 * including maximized, which is a size the user chose.
 */
export function openTimelineWindow(): void {
  if (chrome === "closed" || chrome === "min") {
    chrome = "normal";
    localStorage.setItem(CHROME_KEY, chrome);
    // renderTimelineWindow applies chrome only on its first frame, so without
    // this the height var stays where it was and the window opens 0px tall.
    applyChrome(lastTweaks);
  }
  GUI.requestRender();
}

function setChrome(c: Chrome, tweaks: Tweaking): void {
  chrome = c;
  localStorage.setItem(CHROME_KEY, c);
  applyChrome(tweaks);
  GUI.requestRender();
}

/** The main.ts drag-handle writes `--timeline-height` directly; if the user
 *  drags while min/max/closed, hand control back to "normal" mode. */
function detectManualResize(): void {
  if (chrome === "normal") return;
  if (Math.abs(varHeight() - chromeHeight()) > 8) {
    chrome = "normal";
    localStorage.setItem(CHROME_KEY, chrome);
  }
}

// Render

export function renderTimelineWindow(tweaks: Tweaking): void {
  lastTweaks = tweaks;
  const sketch = tweaks.sketch;
  const group = tweaks.valuesGroup;
  if (!sketch || !group) return;

  // Reset per-frame editor state on every timeline. `authoring` is re-claimed
  // below by the one timeline this window edits; `editorApplyOverride` encodes
  // solo/mute-all so each timeline's update() can honor them without knowing
  // about the editor. Both clear to "sketch drives" when the window is closed.
  const editorActive = chrome !== "closed";
  const systemDisabled = editorActive && disabled;
  const soloTimeline =
    soloId !== null ? sketch.snapshotTimelines.find((t) => t.id === soloId) ?? null : null;
  for (const t of sketch.snapshotTimelines) {
    t.authoring = false;
    t.editorApplyOverride = editorActive
      ? disabled
        ? false
        : soloTimeline
          ? t === soloTimeline
          : null
      : null;
  }
  // Gray-wash the whole window + "Snapshot System Disabled" banner (CSS ::after)
  // while the system is off. Purely presentational; the override loop above is
  // what actually mutes the timelines.
  document
    .querySelector("#timeline-panel")
    ?.classList.toggle("tl-system-disabled", systemDisabled);

  // Restore active timeline from localStorage once per sketch load. Scoped by
  // experimentId — different sketches have different timeline ids, so a
  // shared key would leak one sketch's selection into another's.
  const activeTlKey = `${ACTIVE_TL_KEY}:${tweaks.experimentId}`;
  if (tweaks.experimentId !== restoredForExperimentId) {
    restoredForExperimentId = tweaks.experimentId;
    const stored = localStorage.getItem(activeTlKey);
    if (stored !== null) sketch.activeSnapshotTimeline = stored;
  }
  // Persist active timeline changes (dropdown, debug buttons) to localStorage.
  if (sketch.activeSnapshotTimeline !== lastActiveTimeline) {
    lastActiveTimeline = sketch.activeSnapshotTimeline;
    localStorage.setItem(activeTlKey, sketch.activeSnapshotTimeline);
  }

  if (!chromeApplied) {
    chromeApplied = true;
    applyChrome(tweaks);
  }
  detectManualResize();

  GUI.SetParent("timeline-panel");
  if (!GUI.BeginWindow("timelineWindow")) return;
  if (chrome === "closed") {
    GUI.EndWindow();
    return;
  }

  const tl = sketch.snapshotTimelines.find((t) => t.id === sketch.activeSnapshotTimeline) ?? null;
  const ed = tl ? editorFor(tl.id) : null;
  const ns = group.nameSpace as NS;

  if (tl && ed) {
    // Moving a slider/number in the tweaks panel while a timeline is open
    // implies "I'm authoring this" — flip EDIT on automatically instead of
    // silently dropping the edit's effect on AUTO-ADD until the user notices
    // and clicks EDIT themselves.
    if (!ed.editing && SnapshotTimeline.recentlyEditedAnyKey()) ed.editing = true;
    tl.authoring = ed.editing;

    // `disabled` (the transport's ENABLE/DISABLE toggle) means "don't touch
    // this timeline's data at all" — AUTO-ADD must stay inert while it's off,
    // same as the apply-side mute in editorApplyOverride above, so state
    // never drifts while the system is cleanly switched off.
    if (!disabled && ed.recording && !tl.playing && tl.hasDirty(group)) tl.captureUserEdited(group);
    // The ease selects write a placeholder for "unset" — normalize it away on
    // every per-key ease entry so it can never leak into saved data.
    for (const kf of tl.keyframes) {
      if (!kf.ease) continue;
      for (const k in kf.ease) {
        const e = kf.ease[k];
        if (e.easeIn === EASE_DEFAULT) delete e.easeIn;
        if (e.easeOut === EASE_DEFAULT) delete e.easeOut;
        if (e.easeIn === undefined && e.easeOut === undefined) delete kf.ease[k];
      }
    }
    // The selected section always tracks wherever the playhead currently is
    // — scrubbing, seeking, or dividing a section all just move the
    // playhead, and selection follows from that rather than being tracked
    // separately. Exception: a "stop" section parks the playhead exactly on
    // its own end, which is technically just outside its own range (and
    // possibly the start of the next section) — stay pinned to the section
    // that caused the stop instead of falling through to whatever's next.
    ed.selectedSection = tl.stoppedAtSection ?? tl.activeSection();
  }

  renderTransport(tweaks, tl, ed, group);
  if (tl && ed && chrome !== "min") {
    renderBody(tl, ed, ns);
    renderSelectionEditor(tl, ed, ns, group);
    // renderSections(tl, ed, group);
  }

  // Self-sustaining rAF while playing, so the playhead/readout animate.
  if (tl?.playing) GUI.requestRender();

  wireEvents(tweaks);
  GUI.EndWindow();
}

// Transport row (the whole window when minimized)

function renderTransport(tweaks: Tweaking, tl: SnapshotTimeline | null, ed: EditorState | null, group: TweakGroup): void {
  const sketch = tweaks.sketch;
  const ns = group.nameSpace as NS;
  GUI.BeginGroup("tl_transport", "div.row.tl-transport");

    GUI.ToggleButtonInput(
      (disabled ? "ENABLE" : "DISABLE") + "::.width_3[style=--gui-color-toggle-active-bg:var(--gui-color-3)][title=Disable the whole snapshot system — see the raw sketch]",
      toggleRef(() => disabled, (on) => (disabled = on)),
    );

  if (tl && ed && chrome !== "min") {

    GUI.ToggleButtonInput(
      (ed.editing ? "EDITING" : "EDIT" ) + "::.width_3[style=--gui-color-toggle-active-bg:var(--gui-color-4)]",
      toggleRef(() => ed.editing, (v) => ed.editing = v),
    );

    GUI.ToggleButtonInput(
      "S::.width_1[style=--gui-color-toggle-active-bg:var(--gui-color-5)][title=Apply only this timeline — mutes the rest]",
      toggleRef(() => soloId === tl.id, (on) => (soloId = on ? tl.id : null)),
    );



    const dirty = tl.isDirty(group);
    if (GUI.ButtonInput(dirtyLabel("SAVE", dirty, "width_3") + "[title=Save timeline to file]")) {
      tl.markSaved(group);
      saveToFile(tweaks);
    }
    const revert = dirty ? "REVERT::.width_3" : "REVERT::[disabled].width_3";
    if (GUI.ButtonInput(revert + "[title=Revert timeline to saved]")) tl.revert(group);
  }

  // Classes, not ids: the widget layer has no `#id` in its elType syntax, and
  // a `#` reaches document.createElement as part of the tag name, which throws
  // InvalidCharacterError and takes the rest of this function with it. The
  // suffix still has to differ per spacer — elType feeds the widget-identity
  // hash, so three identical ones would collapse into a single widget.
  GUI.Html("div.tl-tspacer0[style=flex:1]", "");


  if (tl && ed) {

    if (chrome !== "min") {


      if (GUI.ButtonInput(tl.playing ? "<{pause}>::.width_2[title=Pause]" : "<{play}>::.width_2[title=Play]")) {
        tl.playing ? tl.stopPlay() : tl.startPlay({ loop: true });
      }

      if (GUI.ButtonInput("<{backward}>::.width_2[title=Rewind to start]")) {
        tl.stopPlay();
        tl.setTime(0);
      }



      GUI.Html("div.tl-tspacer2[style=flex:1]", "");

      if (
        GUI.ToggleButtonInput(
          "AUTO-ADD::.width_3[style=--gui-color-toggle-active-bg:var(--gui-color-3)]",
          toggleRef(() => ed.recording, (v) => (ed.recording = v)),
        ) && ed.recording
      ) {
        tl.apply(true);
      }
      if (GUI.ButtonInput(dirtyLabel("ADD", tl.hasDirty(group), "width_3") + "[title=Snapshot dirty values to keyframe (or the last-selected uniform, if none are dirty)]")) {
        // Only the values that actually differ from what's saved/applied (see
        // captureDirty) — capturing literally everything would sweep in
        // unrelated clean values. If nothing qualifies (e.g. ADD clicked with
        // no live edit at all), fall back to the last-selected track marker
        // so the button still does *something* useful rather than silently
        // no-op.
        if (!tl.captureDirty(group) && ed.selKey) tl.captureKey(group, ed.selKey);
        tl.stopPlay();
      }
      if (GUI.ButtonInput(dirtyLabel("SET", tl.hasDirty(group), "width_3") + "[title=Apply all values at this keyframe]")) {
        tl.capture(group);
        tl.stopPlay();
      }
      // Timeline default value mode: REL = store keyframes as deltas from the live
      // baseline (one animation, re-composited against whatever variation is
      // active); off = ABS (raw values, coupled to the variation). Flipping
      // rebases existing keyframes so the look is preserved (tl.setMode).
      GUI.ToggleButtonInput(
        "REL::.width_2[title=Relative mode: store keyframes as deltas from the baseline (shareable across looks). Off = absolute.]",
        toggleRef(() => tl.mode === "relative", (v) => tl.setMode(group, v ? "relative" : "absolute")),
      );

      GUI.Html("div.tl-tspacer3[style=flex:1]", "");
      GUI.HSpace();

      const dur = tl.duration;
      GUI.Html("div.tl-time", `${(tl.t * dur).toFixed(1)}<span> / </span>`);
      {
        // Bound directly to the group's own state (not tl.durationWrapper) —
        // a NumberInput mutates its target in place with no method call, so
        // binding to the Tweakable-internal wrapper would get silently
        // reverted next frame when readTweaks() re-syncs it from the group.
        const durProp = ns[`${tl.prefix} / duration`];
        if (durProp) GUI.NumberInput(durProp, "value::.width_2", 0, 50, 0.1);
      }

      GUI.HSpace();

    }
  }


  renderSnapshotSelector(sketch, tweaks);



    // Window chrome — minimize to a bottom bar, maximize, close.
    if (GUI.ButtonInput(chrome === "min" ? "<{expand}>::.width_1[title=Restore]" : "<{collapse}>::.width_1[title=Minimize to bar]")) {
      setChrome(chrome === "min" ? "normal" : "min", tweaks);
    }

  GUI.EndGroup();
}

function renderBody(tl: SnapshotTimeline, ed: EditorState, ns: NS): void {

  // TODO: fix
  if (false) {
    GUI.BeginGroup("tl_body_header", "div.tl-body");
    // Zoom (wheel over the tracks also zooms; drag ruler to scrub)
    if (GUI.ButtonInput("−::.width_1[title=Zoom out]")) zoomBy(ed, tl, 2);
    if (GUI.ButtonInput("+::.width_1[title=Zoom in]")) zoomBy(ed, tl, 0.5);
    if (GUI.ButtonInput("<>::.width_1[title=Fit whole timeline]")) {
      ed.view.start = 0;
      ed.view.span = 1;
    }
    GUI.EndGroup();
  }
  GUI.BeginGroup("tl_body", "div.tl-body");
  GUI.Html("div.tl-row.tl-ruler", rulerHtml(tl, ed.view, ed.selectedSection?.id ?? null));
  // Blank scrub row + section-bands/keyframe-diamonds header rows are fixed
  // above the scroll area (siblings of the ruler), not part of what scrolls —
  // only the per-uniform tracks below them do.
  GUI.Html("div.tl-blank-row", blankScrubRowHtml(tl, ed.view));
  renderSectionBandsRow(tl, ed);
  renderKeyframeDiamondsRow(tl, ed);
  // Scrolls the per-uniform tracks independently of the fixed rows above.
  // `.panel_scroll` on the same div as `.tl-tracks-rest` (rather than
  // wrapping it in a separate BeginScrollSection group) both avoids a
  // redundant nesting div — this is the only thing that ever goes inside —
  // and, more importantly, avoids the `.col` class BeginScrollSection would
  // add: the framework's `.gui_root .col { align-items: flex-start }` rule
  // shrinks a column's children to content width instead of stretching them,
  // which was collapsing every track row down to its label's width.
  //
  // GUI.Html replaces this element's innerHTML outright whenever the rendered
  // string differs from last frame's — which happens on practically every
  // frame (the playhead position alone changes continuously), at 10fps even
  // when nothing the user did should move the view. A wholesale innerHTML
  // swap resets scrollTop to 0, so without saving/restoring it around the
  // call, the list would jump to the top on every idle re-render. scrollTop
  // should only ever change from an explicit action — the user's own scroll,
  // or selectTrack (tweaks-panel click / ensureTracksScrollWired's restore on
  // load) — never as a side effect of re-rendering.
  //
  // The synchronous save/restore below isn't enough on its own: some renders
  // arrive with scrollTop already reset to 0 before this line even runs —
  // confirmed (while debugging) to happen with no observable childList
  // mutation on this element and no set going through its scrollTop property
  // at all, i.e. outside anything this file's code path touches. That points
  // to a browser/compositor-level side effect of the frequent innerHTML
  // churn (not CSS scroll anchoring — disabled via `overflow-anchor: none`
  // in style.css and the resets still happened), landing asynchronously
  // sometime after this function returns. A rAF one frame later re-checks and
  // corrects it before the *next* render would otherwise treat the corrupted
  // 0 as the new legitimate position and propagate it forward.
  const scrollEl = document.querySelector<HTMLElement>("#timeline-panel .tl-tracks-rest");
  if (scrollEl) ensureTracksScrollWired(scrollEl);
  const savedScroll = scrollEl?.scrollTop;
  GUI.Html("div.tl-tracks-rest.panel_scroll", tracksHtml(tl, ed, ns));
  applySelAndHoverClasses(ed);
  if (scrollEl && savedScroll !== undefined) {
    scrollEl.scrollTop = savedScroll;
    requestAnimationFrame(() => {
      if (scrollEl.isConnected && scrollEl.scrollTop !== savedScroll) scrollEl.scrollTop = savedScroll;
    });
  }
  GUI.EndGroup();
}

/** A row with nothing in it but a scrub lane and the playhead — a safe place
 *  to grab and drag the playhead without risking a click on a section handle
 *  or button just below it. */
function blankScrubRowHtml(tl: SnapshotTimeline, view: View): string {
  const playhead = playheadSegment(tl, view, false);
  return `<div class="tl-track tl-track-header"><div class="tl-track-label"></div><div class="tl-lane" data-tlscrub="1">${playhead}</div></div>`;
}

/** Section-bands header row: same lane/playhead/scrub as any track row, but
 *  its label column holds the add/remove-section buttons (identical to the
 *  ones in the Sections row below) instead of a uniform name. */
function renderSectionBandsRow(tl: SnapshotTimeline, ed: EditorState): void {
  const view = ed.view;
  const playhead = playheadSegment(tl, view, false);

  GUI.BeginGroup("tl_section_band_row", "div.tl-track.tl-track-header");
  GUI.BeginGroup("tl_section_band_label", "div.tl-track-label.tl-section-btns");
  if (GUI.ButtonInput("<{plus}>::.width_1[title=Divide the section at the playhead]")) {
    ed.selectedSection = tl.divideSection();
  }
  const removable = !!ed.selectedSection;
  if (
    GUI.ButtonInput(removable ? "<{close}>::.width_1[title=Remove selected section]" : "<{close}>::[disabled].width_1") &&
    ed.selectedSection
  ) {
    tl.removeSection(ed.selectedSection);
    ed.selectedSection = null;
  }
  GUI.SelectInput(
    ed.selectedSection ?? NO_SECTION_PLAYBACK,
    removable ? "playback::.width_1[title=Playback mode for the selected section]" : "playback::[disabled].width_1[title=Playback mode for the selected section]",
    PLAYBACK_OPTIONS,
  );
  if (
    GUI.ButtonInput(removable ? "<{play}>::.width_1[title=Play from the start of the selected section]" : "<{play}>::[disabled].width_1") &&
    ed.selectedSection
  ) {
    tl.setTime(tl.sectionRange(ed.selectedSection.id)[0]);
    tl.startPlay({ loop: true });
  }
  GUI.EndGroup();
  GUI.Html("div.tl-lane[data-tlscrub=1]", `${sectionBandsHtml(tl, view, ed.selectedSection?.id ?? null)}${playhead}`);
  GUI.EndGroup();
}

/** Keyframe-diamonds header row: same lane/playhead/scrub as any track row,
 *  but its label column holds the prev/next/delete-keyframe buttons (moved
 *  here from the transport row) instead of a uniform name — the same
 *  live-group-in-the-label pattern as the section-bands row above it. */
function renderKeyframeDiamondsRow(tl: SnapshotTimeline, ed: EditorState): void {
  const view = ed.view;
  const playhead = playheadSegment(tl, view, false);

  // Section boundary lines, shared with the per-uniform rows below.
  let bounds = "";
  for (const s of tl.sectionKeyframes) {
    const x = xPct(view, s.time);
    if (x >= 0 && x <= 100) bounds += `<div class="tl-secline" style="left:${x.toFixed(3)}%"></div>`;
  }

  GUI.BeginGroup("tl_kfd_row", "div.tl-track.tl-track-header");
  GUI.BeginGroup("tl_kfd_label", "div.tl-track-label.tl-section-btns");
  if (GUI.ButtonInput("<{chevronLeft}>::.width_1[title=Previous keyframe]")) {
    tl.gotoPrev();
    tl.stopPlay();
  }
  if (GUI.ButtonInput("<{chevronRight}>::.width_1[title=Next keyframe]")) {
    tl.gotoNext();
    tl.stopPlay();
  }
  if (GUI.ButtonInput("<{close}>::.width_1[title=Delete keyframe at playhead]")) tl.deleteNearest();
  GUI.EndGroup();
  GUI.Html("div.tl-lane[data-tlscrub=1]", `${bounds}${keyframeDiamondsHtml(tl, view)}${playhead}`);
  GUI.EndGroup();
}

function rulerHtml(tl: SnapshotTimeline, view: View, selectedId: string | null): string {
  const parts: string[] = [`<div class="tl-track-label tl-ruler-label">${Math.round(1 / view.span)}×</div>`, `<div class="tl-lane" data-tlscrub="1">`];

  parts.push(sectionBandsHtml(tl, view, selectedId));

  // Time ticks.
  const step = tickStep(view.span);
  const decimals = step >= 0.1 ? 1 : step >= 0.01 ? 2 : 3;
  for (let t = Math.ceil(view.start / step) * step; t <= view.start + view.span + 1e-9; t += step) {
    const x = xPct(view, t);
    if (x < 0 || x > 100) continue;
    parts.push(`<div class="tl-tick" style="left:${x.toFixed(3)}%"><span>${t.toFixed(decimals)}</span></div>`);
  }

  parts.push(keyframeDiamondsHtml(tl, view));
  parts.push(playheadSegment(tl, view, true));
  parts.push(`</div>`);
  return parts.join("");
}

/** Section bands — the visual aid: alternating tinted spans with labels. A
 *  band's start and end are each their own drag handle (rather than one
 *  shared boundary), so the end of a section can be pulled independently of
 *  the next section's start — opening a gap between them (dragging into the
 *  neighbor pushes it back rather than overlapping it). */
function sectionBandsHtml(tl: SnapshotTimeline, view: View, selectedId: string | null): string {
  let out = "";
  const secs = tl.sectionKeyframes;
  for (let i = 0; i < secs.length; i++) {
    const [from, to] = tl.sectionRange(secs[i].id);
    const l = xPct(view, from);
    const w = xPct(view, to) - l;
    if (l > 100 || l + w < 0) continue;
    const hue = (i * 63) % 360;
    const selected = secs[i].id === selectedId;
    const lightness = selected ? 55 : 30;
    const alpha = selected ? 0.6 : 0.35;
    out +=
      `<div class="tl-section-band" style="left:${l.toFixed(3)}%;width:${w.toFixed(3)}%;background:hsl(${hue} 45% ${lightness}% / ${alpha});border-left:1px solid hsl(${hue} 60% 55% / .8)">` +
      `<span>${secs[i].id}</span>${playbackIconHtml(secs[i].playback)}</div>`;
    if (l >= -1 && l <= 101) {
      out += `<div class="tl-section-handle" data-section-id="${secs[i].id}" data-edge="start" style="left:${l.toFixed(3)}%" title="Drag to move ${secs[i].id}'s start"></div>`;
    }
    const r = xPct(view, to);
    if (r >= -1 && r <= 101) {
      out += `<div class="tl-section-handle" data-section-id="${secs[i].id}" data-edge="end" style="left:${r.toFixed(3)}%" title="Drag to move ${secs[i].id}'s end"></div>`;
    }
  }
  return out;
}

/** Snapshot keyframe diamonds, one per keyframe time regardless of which
 *  uniforms it touches (click = seek exactly there, drag = move the whole
 *  keyframe). */
function keyframeDiamondsHtml(tl: SnapshotTimeline, view: View): string {
  let out = "";
  const nearest = tl.nearest();
  for (const kf of tl.keyframes) {
    const x = xPct(view, kf.time);
    if (x < -1 || x > 101) continue;
    const active = nearest && kf.time === nearest.time ? " tl-active" : "";
    out += `<div class="tl-kfd${active}" data-time="${kf.time}" style="left:${x.toFixed(3)}%"></div>`;
  }
  return out;
}

function tracksHtml(tl: SnapshotTimeline, ed: EditorState, ns: NS): string {
  const keys = tl.trackKeys();
  const view = ed.view;

  // Section boundary lines, shared by every lane (visual aid across tracks).
  let bounds = "";
  for (const s of tl.sectionKeyframes) {
    const x = xPct(view, s.time);
    if (x >= 0 && x <= 100) bounds += `<div class="tl-secline" style="left:${x.toFixed(3)}%"></div>`;
  }

  const playhead = playheadSegment(tl, view, false);
  const rows: string[] = [];
  if (keys.length === 0) {
    rows.push(`<div class="tl-empty">No keyframes.</div>`);
  } else {
    for (const key of keys) {
      // Every row here is tracked by definition, so `has_timeline` is
      // unconditional; `timeline_relative` and the tint itself are the exact
      // same classes the tweaks panel's own rows carry (see markTimelineControlled
      // in gui.ts) — reusing that CSS rather than restyling this row from
      // scratch, so a track looks identical to its panel counterpart.
      const relative = tl.effectiveMode(key) === "relative" ? " timeline_relative" : "";
      // Deliberately NOT keying `.tl-sel`/`.tl-hover` off ed.selKey/hoverKey
      // here — applySelAndHoverClasses (called after every render's GUI.Html
      // swap, in renderBody) sets them directly on the DOM instead. Folding
      // them into this string would make selecting or hovering a track
      // trigger the same innerHTML-churn GUI.Html swap documented on
      // renderBody's GUI.Html call — the thing responsible for the "scroll
      // resets when I move the mouse over it" (and, equally, when clicking a
      // track) bug this split exists to avoid.
      rows.push(
        `<div class="tl-track has_timeline${relative}" data-key="${key}">` +
          `<div class="tl-track-label" title="${key}">${shortKey(key)}</div>` +
          `<div class="tl-lane" data-tlscrub="1">${bounds}${curveSvg(tl, key, view, ns)}${markersWithLeft(tl, key, view, ed)}${playhead}</div>` +
          `</div>`,
      );
    }
  }
  return rows.join("");
}


function renderSnapshotSelector(sketch: Tweaking["sketch"], tweaks: Tweaking): void {
  renderRefSelector("tlSelect", {
    target: sketch,
    activeKey: "activeSnapshotTimeline",
    ids: [NONE, ...sketch.snapshotTimelines.map((tl) => tl.id)],
    onChange: (name) => {
      setChrome("normal", tweaks);
      sketch.editSnapshotTimeline(name);
    }
  });
}


function zoomBy(ed: EditorState, tl: SnapshotTimeline, factor: number): void {
  zoomAt(ed.view, tl.t, factor);
  GUI.requestRender();
}

/** Zoom the view by `factor` keeping timeline position `t` fixed on screen. */
function zoomAt(view: View, t: number, factor: number): void {
  const span = clamp(view.span * factor, MIN_SPAN, 1);
  const anchor = clamp(t, view.start, view.start + view.span);
  view.start = clamp(anchor - (anchor - view.start) * (span / view.span), 0, 1 - span);
  view.span = span;
}

/** The red time-marker segment for one lane, or "" if the playhead is scrolled
 *  out of the visible view. `withHead` adds the grab-handle triangle and the
 *  ruler's taller sizing (26px vs. a track's 22px — each lane's height is a
 *  hard constant here, not resolved from the parent, for the same reason as
 *  ticks/section lines above). */
function playheadSegment(tl: SnapshotTimeline, view: View, withHead: boolean): string {
  // Gray "snapped" playhead: where a keyframe added right now would land (the
  // live time rounded to the grid). Rendered first so the red live playhead
  // draws over it; omitted when it coincides with the live time (nothing to
  // show) so the two don't fight for the same pixel.
  let out = "";
  const snapped = tl.snapTime(tl.t);
  if (snapped !== tl.t) {
    const sx = xPct(view, snapped);
    if (sx >= 0 && sx <= 100) out += `<div class="tl-playhead tl-playhead-snapped" style="left:${sx.toFixed(3)}%"></div>`;
  }

  const x = xPct(view, tl.t);
  if (x < 0 || x > 100) return out;
  const cls = withHead ? "tl-playhead tl-playhead-ruler" : "tl-playhead";
  const head = withHead ? "<i></i>" : "";
  return out + `<div class="${cls}" style="left:${x.toFixed(3)}%">${head}</div>`;
}

/** Pick a tick step (in timeline units) giving a readable tick density. */
function tickStep(span: number): number {
  for (const s of [0.25, 0.1, 0.05, 0.025, 0.01, 0.005, 0.0025]) {
    if (span / s >= 4 && span / s <= 14) return s;
  }
  return span / 8;
}


function markersWithLeft(tl: SnapshotTimeline, key: string, view: View, ed: EditorState): string {
  let out = "";
  for (const kf of tl.keyframes) {
    if (kf.values[key] === undefined) continue;
    const x = xPct(view, kf.time);
    if (x < -1 || x > 101) continue;
    // `.tl-sel` deliberately not folded in here either — see the comment on
    // the equivalent track-row omission in tracksHtml.
    const keyEase = kf.ease?.[key];
    const eased = keyEase?.easeIn || keyEase?.easeOut ? " tl-eased" : "";
    out += `<div class="tl-marker${eased}" data-key="${key}" data-time="${kf.time}" style="left:${x.toFixed(3)}%" title="${shortKey(key)} @ ${kf.time}"></div>`;
  }
  return out;
}

/** Re-applies `.tl-sel` (the selected track/marker) and `.tl-hover` (see
 *  setHoverKey) directly to the DOM — called after every tracks-list render
 *  in renderBody, since a genuine content rebuild (e.g. adding/removing a
 *  keyframe) recreates these elements from scratch and would otherwise leave
 *  a currently-selected or -hovered row unmarked until the next click/hover.
 *  Neither class is encoded in tracksHtml/markersWithLeft's own strings (see
 *  their comments) specifically so that changing *only* selection or hover
 *  never forces that swap in the first place — this call is what makes that
 *  safe: the classes still end up applied, just via direct DOM writes
 *  instead of round-tripping through GUI.Html's string diff. */
function applySelAndHoverClasses(ed: EditorState): void {
  for (const track of document.querySelectorAll<HTMLElement>("#timeline-panel .tl-track[data-key]")) {
    track.classList.toggle("tl-sel", track.dataset.key === ed.selKey);
    track.classList.toggle("tl-hover", track.dataset.key === hoverKey);
  }
  for (const marker of document.querySelectorAll<HTMLElement>("#timeline-panel .tl-marker[data-key][data-time]")) {
    const isSel = marker.dataset.key === ed.selKey && parseFloat(marker.dataset.time ?? "") === ed.selTime;
    marker.classList.toggle("tl-sel", isSel);
  }
}

/** Stops sampled across a colour track's visible range. */
const GRADIENT_STOPS = 24;

/** `[r,g,b,a]` in 0..1 as a CSS colour. Alpha is dropped: the strip sits on a
 *  dark lane, so a translucent colour would read as a darker one rather than
 *  as transparency, which is worse than not showing it. */
function cssRgb(v: number[]): string {
  const c = (n: number) => Math.round(clamp(n, 0, 1) * 255);
  return `rgb(${c(v[0])},${c(v[1])},${c(v[2])})`;
}

/**
 * A colour track drawn as the ramp it actually plays.
 *
 * There is no single number to plot, but the sequence of colours *is* the
 * thing being authored, and a lane showing only bare diamonds gives no idea
 * what happens between them. Sampled through {@link sampleKey}, so the strip
 * shows the real eased interpolation rather than a straight blend between
 * neighbouring keys.
 */
function gradientSvg(tl: SnapshotTimeline, key: string, view: View, ns: NS): string {
  const prop = ns[key];
  const relative = tl.effectiveMode(key) === "relative";
  const base: number[] | undefined = Array.isArray(prop?.saved) ? prop.saved : undefined;

  const stops: string[] = [];
  for (let i = 0; i < GRADIENT_STOPS; i++) {
    const f = i / (GRADIENT_STOPS - 1);
    // Relative keys ramp in from "no effect" (zero delta), absolute from the
    // sketch's own baseline — the same split curveSvg makes.
    const v = sampleKey(tl.keyframes, key, view.start + view.span * f, relative ? undefined : base);
    if (!Array.isArray(v)) continue;
    const composed = relative && base ? v.map((c, j) => c + (base[j] ?? 0)) : v;
    stops.push(`<stop offset="${(f * 100).toFixed(1)}%" stop-color="${cssRgb(composed)}"/>`);
  }
  if (stops.length < 2) return "";

  // Gradient ids share the document, so they are namespaced by track key.
  const id = `tlgrad_${tl.id}_${key}`.replace(/[^\w]/g, "_");
  return (
    `<svg class="tl-gradient" viewBox="0 0 100 100" preserveAspectRatio="none">` +
    `<defs><linearGradient id="${id}" x1="0" x2="1" y1="0" y2="0">${stops.join("")}</linearGradient></defs>` +
    `<rect x="0" y="0" width="100" height="100" fill="url(#${id})"/></svg>`
  );
}

/** Eased value curve for a numeric track, sampled across the visible range. For
 *  a relative key the stored values are deltas, so both the range and the
 *  sampled points are composited with the baseline — the curve plots the actual
 *  animated value, not the raw offset. */
function curveSvg(tl: SnapshotTimeline, key: string, view: View, ns: NS): string {
  const prop = ns[key];
  const baseline: number | undefined = typeof prop?.saved === "number" ? prop.saved : undefined;
  const relative = tl.effectiveMode(key) === "relative";
  const compose = (v: number) => (relative ? v + (baseline ?? 0) : v);

  const vals: number[] = [];
  for (const kf of tl.keyframes) {
    const v = kf.values[key];
    if (v === undefined) continue;
    // A colour interpolates, so it has a shape worth showing — just not one a
    // single polyline can carry. It gets the ramp itself instead.
    if (Array.isArray(v) && (v.length === 3 || v.length === 4)) {
      return gradientSvg(tl, key, view, ns);
    }
    if (typeof v !== "number") return ""; // vectors/strings: markers only
    vals.push(compose(v));
  }
  if (vals.length === 0) return "";

  if (baseline !== undefined) vals.push(baseline);

  // Normalize against the control's range when it has one, else the data.
  let lo = typeof prop?.n1 === "number" ? prop.n1 : Math.min(...vals);
  let hi = typeof prop?.n2 === "number" ? prop.n2 : Math.max(...vals);
  if (hi <= lo) {
    lo -= 0.5;
    hi += 0.5;
  }

  // Relative keys ramp in from 0 (no effect); absolute from the sketch baseline.
  const rampBaseline = relative ? 0 : baseline;
  const pts: string[] = [];
  for (let i = 0; i < CURVE_SAMPLES; i++) {
    const t = view.start + (view.span * i) / (CURVE_SAMPLES - 1);
    const v = sampleKey(tl.keyframes, key, t, rampBaseline);
    if (typeof v !== "number") continue;
    const y = 100 - clamp((compose(v) - lo) / (hi - lo), 0, 1) * 100;
    pts.push(`${((i / (CURVE_SAMPLES - 1)) * 100).toFixed(2)},${y.toFixed(2)}`);
  }
  return `<svg class="tl-curve" viewBox="0 0 100 100" preserveAspectRatio="none"><polyline points="${pts.join(" ")}"/></svg>`;
}

// Selected-marker editor: value + ease in/out + delete

/** Two independent selections drive this row: `ed.selKey` (a uniform,
 *  possibly with no keyframe picked yet — set by clicking a track label or a
 *  uniform's row in the tweaks panel) and `ed.selTime` (which keyframe,
 *  set together with `selKey` by clicking a marker). The value/ease editor
 *  needs a concrete keyframe for `selKey` at `selTime` and hides without one;
 *  the ADD/REL/✕/DEL ALL actions only need `selKey` and stay available
 *  either way, grouped together on the right. */
function renderSelectionEditor(tl: SnapshotTimeline, ed: EditorState, ns: NS, group: TweakGroup): void {
  if (!ed.selKey) return;
  const key = ed.selKey;
  const kf = tl.keyframeAt(ed.selTime);
  const kfHasKey = !!kf && kf.values[key] !== undefined;

  GUI.HSpace();

  GUI.BeginGroup("tl_selrow", "div.row.tl-selrow");
  GUI.Html("div.tl-selname", `${shortKey(key)}`);

  if (kfHasKey) {
    const before = kf!.values[key];
    renderUniformControls(kf!.values, key, ns[key]);
    // Push keyframe edits to the live uniform so they take effect immediately —
    // compositing baseline + delta for relative keys (the stored value is a delta).
    if (ns[key] && kf!.values[key] !== before) {
      ns[key].value = tl.effectiveMode(key) === "relative" ? addDelta(kf!.values[key], ns[key].saved) : kf!.values[key];
      tl.dirtyKeys.add(key);
    }

    kf!.ease ??= {};
    const keyEase = (kf!.ease[key] ??= {});
    GUI.Label("in::.tl-easelabel::.width_2[title=Ease toward this keyframe]");
    GUI.SelectInput(keyEase, "easeIn::.width_3", EASE_OPTIONS);
    GUI.Label("out::.tl-easelabel::.width_2[title=Ease leaving this keyframe]");
    GUI.SelectInput(keyEase, "easeOut::.width_3", EASE_OPTIONS);
  }

  GUI.Html("div.tl-selrow-spacer[style=flex:1]", "");

  GUI.BeginGroup("tl_selrow_actions", "div.row.tl-selrow-actions");
  if (GUI.ButtonInput("ADD::.width_1[title=Add a keyframe of this uniform at the playhead]")) {
    tl.captureKey(group, key);
    ed.selTime = tl.snapTime(tl.t);
  }
  // Per-key mode override: REL stores this key's keyframes as deltas from the
  // baseline even if the timeline default is absolute (or vice-versa). Toggling
  // rebases just this key's keyframes (tl.setKeyMode). Needs only `key`, not
  // a specific keyframe.
  GUI.ToggleButtonInput(
    "REL::.width_2[title=Store this key's keyframes relative to the baseline]",
    toggleRef(() => tl.effectiveMode(key) === "relative", (v) => tl.setKeyMode(group, key, v ? "relative" : "absolute")),
  );
  if (
    GUI.ButtonInput(
      kfHasKey
        ? "✕::.width_1[title=Remove this value from the keyframe]"
        : "✕::[disabled].width_1[title=Remove this value from the keyframe]",
    ) &&
    kfHasKey
  ) {
    tl.removeKeyframeValue(group, key, kf!);
  }
  if (GUI.ButtonInput("DEL ALL::.width_3[title=Delete all keyframes for this uniform]")) {
    tl.removeAllKeyframesForKey(group, key);
    ed.selKey = null;
  }
  GUI.EndGroup();

  GUI.EndGroup();
}

// Sections: select/add/remove/navigate + name/playback editor

function renderSections(tl: SnapshotTimeline, ed: EditorState, group?: TweakGroup): void {
  GUI.BeginGroup("tl_section_row_" + tl.id, "div.row.tl-sections");
  GUI.Label("Sections::.tl-easelabel");
  tl.sectionKeyframes.forEach((s, i) => {
    GUI.PushId(i);
    const clicked = GUI.ToggleButtonInput(
      `${s.id}::.width_3`,
      toggleRef(() => ed.selectedSection === s, (on) => (ed.selectedSection = on ? s : null)),
    );
    if (clicked) {
      tl.stopPlay();
      tl.setTime(s.time);
    }
    GUI.PopId();
  });

  if (GUI.ButtonInput("<{plus}>::.width_1[title=Divide the section at the playhead]")) {
    ed.selectedSection = tl.divideSection();
  }
  const removable = !!ed.selectedSection;
  if (
    GUI.ButtonInput(removable ? "<{close}>::.width_1[title=Remove selected section]" : "<{close}>::[disabled].width_1") &&
    ed.selectedSection
  ) {
    tl.removeSection(ed.selectedSection);
    ed.selectedSection = null;
  }
  if (GUI.ButtonInput("<{chevronLeft}>::.width_1[title=Previous section]")) tl.gotoPrevSection();
  if (GUI.ButtonInput("<{chevronRight}>::.width_1[title=Next section]")) tl.gotoNextSection();

  const sel = ed.selectedSection;
  if (sel) {
    GUI.Label("name::.tl-easelabel");
    GUI.TextInput(sel, "id::.width_3");
    GUI.SelectInput(sel, "playback::.width_3", PLAYBACK_OPTIONS);
  }
  GUI.EndGroup();
}

// DOM events (one-time, delegated): scrub, marker select, wheel zoom/pan.
// Injected HTML can't return through the immediate-mode GUI, so these bridge
// back into it and request a re-render.

function activeTimeline(tweaks: Tweaking): SnapshotTimeline | undefined {
  return tweaks.sketch?.snapshotTimelines.find((t) => t.id === tweaks.sketch?.activeSnapshotTimeline);
}

/** Run `onMove(time)` for a pointer drag (fired once immediately, then on every
 *  move), mapping clientX → 0..1 timeline time via the lane's rect captured
 *  *once* at `e` — the lane's DOM is re-created every render, so it must not be
 *  re-queried mid-drag. `onEnd`, if given, fires once on release (e.g. to
 *  finalize state that should only take effect once the drag is done). */
function dragTime(view: View, lane: HTMLElement, e: PointerEvent, onMove: (t: number, first: boolean) => void, onEnd?: () => void): void {
  const rect = lane.getBoundingClientRect();
  const at = (clientX: number) => clamp(view.start + ((clientX - rect.left) / rect.width) * view.span, 0, 1);
  let first = true;
  const move = (ev: { clientX: number }) => {
    onMove(at(ev.clientX), first);
    first = false;
    GUI.requestRender();
  };
  move(e);
  const up = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    onEnd?.();
    if (onEnd) GUI.requestRender();
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}

/** Drag a keyframe in time, preserving the grab offset so the initial press
 *  never nudges it and the playhead tracks the keyframe. */
function dragKeyframe(tl: SnapshotTimeline, ed: EditorState, lane: HTMLElement, kf: Keyframe, e: PointerEvent, group?: TweakGroup): void {
  let offset = 0;
  dragTime(ed.view, lane, e, (t, first) => {
    if (first) offset = t - kf.time;
    else tl.moveKeyframe(kf, t - offset);
    if (ed.selKey) ed.selTime = kf.time;
    tl.setTime(kf.time);
  });
}

/** Drag one uniform's value in time, independent of any other value sharing
 *  its current keyframe (see SnapshotTimeline.moveKeyframeValue). Tracks the
 *  value's current time as a plain number rather than a `Keyframe` reference,
 *  since a move can delete the source keyframe or reparent the value into a
 *  different (pre-existing) one. */
function dragKeyframeValue(tl: SnapshotTimeline, ed: EditorState, lane: HTMLElement, key: string, startTime: number, e: PointerEvent): void {
  let offset = 0;
  let curTime = startTime;
  dragTime(ed.view, lane, e, (t, first) => {
    if (first) {
      offset = t - curTime;
      return;
    }
    curTime = tl.moveKeyframeValue(key, curTime, t - offset);
    ed.selTime = curTime;
    tl.setTime(curTime);
  });
}

function wireEvents(tweaks: Tweaking): void {
  const panel = document.querySelector<HTMLElement>("#timeline-panel");
  if (!panel || panel.dataset.guiInit) return;
  panel.dataset.guiInit = "1";
  const group = tweaks.valuesGroup;

  // Hovering a track lights up its counterpart in the tweaks panel (and this
  // row itself) via the shared hoverKey; leaving the panel clears it.
  panel.addEventListener("pointermove", (e) => {
    const track = (e.target as HTMLElement).closest<HTMLElement>(".tl-track[data-key]");
    setHoverKey(track?.dataset.key ?? null);
  });
  panel.addEventListener("pointerleave", () => setHoverKey(null));

/**
 * Whether a keystroke landed somewhere that takes typed input, and so must not
 * be hijacked by the timeline's shortcuts. Covers the code editor (Monaco
 * routes typing through a hidden textarea inside #code-panel), ordinary form
 * fields, and any contenteditable.
 */
function isTextEntryTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.closest !== "function") return false;
  if (el.closest("#code-panel")) return true;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

  // Keyboard shortcuts, gated on the window being open and no text/number
  // field elsewhere having focus (GUI.WantCaptureKeyboard) — otherwise typing
  // e.g. "8 0" into a value field would scrub/delete instead of entering text.
  document.addEventListener("keydown", (e) => {
    if (chrome === "closed" || GUI.WantCaptureKeyboard()) return;
    // GUI.WantCaptureKeyboard() only knows about the tweaks panel's own
    // fields. Anything else that takes typed input — the code editor's hidden
    // textarea, a plain <input> — has to be excluded here, or these shortcuts
    // eat the keystroke: Space stopped inserting spaces in the shader editor,
    // and Backspace/arrows were being swallowed the same way.
    if (isTextEntryTarget(e.target)) return;
    const tl = activeTimeline(tweaks);
    if (!tl || !group) return;
    const ed = editorFor(tl.id);

    if (e.code === "Space") {
      e.preventDefault();
      tl.playing ? tl.stopPlay() : tl.startPlay({ loop: true });
    } else if (e.code === "ArrowRight") {
      e.preventDefault();
      tl.stopPlay();
      tl.setTime(tl.snapTime(tl.t + 1 / GRID));
    } else if (e.code === "ArrowLeft") {
      e.preventDefault();
      tl.stopPlay();
      tl.setTime(tl.snapTime(tl.t - 1 / GRID));
    } else if (e.code === "Delete" || e.code === "Backspace") {
      // A selected track marker (a specific uniform's value at a keyframe)
      // takes priority over the section the playhead happens to sit in —
      // the marker is a deliberate click-to-select, the section is just
      // wherever the playhead currently is (see the `ed.selectedSection =`
      // assignment above in renderTimelineWindow).
      if (ed.selKey) {
        const kf = tl.keyframeAt(ed.selTime);
        if (kf && kf.values[ed.selKey] !== undefined) {
          e.preventDefault();
          tl.removeKeyframeValue(group, ed.selKey, kf);
          ed.selKey = null;
        }
      } else if (ed.selectedSection) {
        e.preventDefault();
        tl.removeSection(ed.selectedSection);
        ed.selectedSection = null;
      }
    } else {
      return;
    }
    GUI.requestRender();
  });

  panel.addEventListener("pointerdown", (e) => {
    const tl = activeTimeline(tweaks);
    if (!tl) return;
    const el = e.target as HTMLElement;
    const ed = editorFor(tl.id);
    tl.stopPlay();

    // Track marker: select it, then drag horizontally to move just this
    // uniform's value in time — independent of any other uniform sharing its
    // keyframe. Grid-snapping means a click that doesn't cross a cell just
    // selects.
    const marker = el.closest<HTMLElement>(".tl-marker");
    if (marker) {
      const key = marker.dataset.key ?? null;
      ed.selKey = key;
      const kf = tl.keyframeAt(parseFloat(marker.dataset.time ?? "0"));
      const lane = marker.closest<HTMLElement>("[data-tlscrub]");
      if (kf) ed.selTime = kf.time;
      if (kf && key && lane) {
        e.preventDefault();
        e.stopPropagation();
        dragKeyframeValue(tl, ed, lane, key, kf.time, e);
      } else {
        GUI.requestRender();
      }
      return;
    }

    // Track label: select this uniform on its own, independent of any
    // specific keyframe — so the bottom row's ADD/REL/✕/DEL ALL buttons can
    // target a uniform before (or without ever) picking one of its markers.
    const trackLabel = el.closest<HTMLElement>(".tl-track-label");
    if (trackLabel && trackLabel.title) {
      e.preventDefault();
      ed.selKey = trackLabel.title;
      // Mirror the panel→timeline link the other way: reveal this uniform in
      // the tweaks panel (switching to the Values tab and scrolling to it).
      scrollPanelToKey(trackLabel.title);
      GUI.requestRender();
      return;
    }

    // Ruler keyframe diamond: drag to move the whole keyframe in time.
    const kfd = el.closest<HTMLElement>(".tl-kfd");
    if (kfd) {
      const kf = tl.keyframeAt(parseFloat(kfd.dataset.time ?? "0"));
      const lane = kfd.closest<HTMLElement>("[data-tlscrub]");
      if (kf && lane) {
        e.preventDefault();
        e.stopPropagation();
        dragKeyframe(tl, ed, lane, kf, e, group);
      }
      return;
    }

    // Section boundary handle: drag its start or end independently — they're
    // no longer forced to match the neighboring section, so this can open a
    // gap. Dragging *into* the neighbor instead pushes its near edge back
    // (never inverting it); if that leaves it zero-length, it's dropped once
    // the drag ends, not mid-drag. Selection isn't touched here; it always
    // tracks the playhead (see renderSections), not whatever was last dragged.
    const handle = el.closest<HTMLElement>(".tl-section-handle");
    if (handle) {
      const section = tl.sectionKeyframes.find((s) => s.id === handle.dataset.sectionId);
      const lane = handle.closest<HTMLElement>("[data-tlscrub]");
      if (section && lane) {
        e.preventDefault();
        e.stopPropagation();
        if (handle.dataset.edge === "end") {
          dragTime(
            ed.view,
            lane,
            e,
            (t) => tl.resizeSectionEnd(section, t),
            () => tl.pruneZeroLengthSections(),
          );
        } else {
          dragTime(
            ed.view,
            lane,
            e,
            (t) => tl.moveSection(section, t),
            () => tl.pruneZeroLengthSections(),
          );
        }
      }
      return;
    }

    // Any lane (ruler or track) background: scrub — drag moves the playhead.
    const lane = el.closest<HTMLElement>("[data-tlscrub]");
    if (!lane) return;
    e.preventDefault();
    dragTime(ed.view, lane, e, (t) => tl.setTime(t));
  });

  // Wheel over the body: pinch / ctrl / alt + wheel zooms at the cursor,
  // shift + wheel (or horizontal wheel) pans. Plain vertical wheel is left
  // alone so the track list scrolls natively.
  panel.addEventListener(
    "wheel",
    (e) => {
      const tl = activeTimeline(tweaks);
      const body = (e.target as HTMLElement).closest<HTMLElement>(".tl-body");
      if (!tl || !body) return;
      const zooming = e.ctrlKey || e.metaKey || e.altKey;
      const panning = e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY);
      if (!zooming && !panning) return;
      e.preventDefault();
      const view = editorFor(tl.id).view;
      if (zooming) {
        const rect = body.getBoundingClientRect();
        const frac = clamp((e.clientX - rect.left - LABEL_W) / (rect.width - LABEL_W), 0, 1);
        zoomAt(view, view.start + frac * view.span, Math.exp(e.deltaY * 0.0015));
      } else {
        const pan = e.shiftKey ? e.deltaY : e.deltaX;
        view.start = clamp(view.start + (pan / 500) * view.span, 0, 1 - view.span);
      }
      GUI.requestRender();
    },
    { passive: false },
  );
}
