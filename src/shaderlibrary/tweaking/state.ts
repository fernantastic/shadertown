import { normalizeSketchPlayback } from "../sketchSettings";
import { GUI } from "../thirdparty/tweaks/tweaks/gui";
import type { TweakGroup } from "../thirdparty/tweaks/tweaks/tweaks";
import type { TweakSource } from "../Experiment";
import { splatSpriteUrl } from "../utils/textures";
import type { Tweaking } from "./Tweaking";
import { isRuntimeKey } from "./experiment";
import { restoreTimelines, allTimelineOverrideBase } from "./timeline/SnapshotTimeline";
import {
  extractValues,
  flattenNested,
  hexToRgba,
  isFolder,
  nestFlat,
  tweaksFileFor,
  type Preset,
  type VariationSnapshot,
  type TweaksFile,
  type SerializedTimeline,
} from "./utils";

export function getVersions(tweaks: Tweaking): Record<string, VariationSnapshot> {
  try {
    const s = sessionStorage.getItem(tweaks.VKEY);
    return s ? JSON.parse(s) : {};
  } catch {
    return {};
  }
}

export function setVersions(
  tweaks: Tweaking,
  versions: Record<string, VariationSnapshot>,
): void {
  sessionStorage.setItem(tweaks.VKEY, JSON.stringify(versions));
}

export async function loadTweaksFile(tweaks: Tweaking, id: string): Promise<void> {
  if (!id) return;
  const data = await tweaksFileFor(id);
  tweaks.playbackSettings = normalizeSketchPlayback(data?.baseline);
  tweaks.canvas.playbackSettings = tweaks.playbackSettings;

  const applyBaseline = (group: TweakGroup, base?: Record<string, any>) => {
    if (!base) return;
    const ns = group.nameSpace as Record<string, any>;
    for (const k in base) {
      if (ns[k]) {
        ns[k].saved = base[k];
        ns[k].value = base[k];
      }
    }
  };

  const baseline = flattenNested(data?.baseline?.sketch ?? {});
  applyBaseline(tweaks.valuesGroup, baseline);
  for (const [key, saved] of Object.entries(baseline)) {
    if (isInactiveAudioKey(tweaks, key, saved)) {
      tweaks.inactiveAudioUniforms.set(key, { value: saved, saved, variation: "" });
    }
  }
  applyBaseline(
    tweaks.passesGroup,
    data?.baseline?.passes && flattenNested(data.baseline.passes),
  );

  // Old files may still have a per-variation `passes` block (back-compat) —
  // it's ignored now that passes are sketch-scoped (baseline.passes above).
  const variations: Record<string, VariationSnapshot> = {};
  for (const name in data?.variations ?? {}) {
    const snap = data!.variations[name];
    variations[name] = {
      sketch: snap.sketch && flattenNested(snap.sketch),
      timelines: snap.timelines,
    };
  }

  let main = data?.main ?? "";
  if (Object.keys(variations).length === 0) {
    variations[tweaks.DEFAULT_VARIATION] = snapshot(tweaks);
    main = tweaks.DEFAULT_VARIATION;
  }
  if (!variations[main]) main = Object.keys(variations)[0];
  setVersions(tweaks, variations);
  tweaks.mainVariation = main;

  const remembered = tweaks.experimentId
    ? sessionStorage.getItem(selectionKey(tweaks))
    : null;
  const selected = remembered && variations[remembered] ? remembered : main;

  versionLoad(tweaks, variations, selected);
  tweaks.presetVersion = selected;
  rememberSelection(tweaks);
}

export function selectionKey(tweaks: Tweaking): string {
  return `tweaks_selected:${tweaks.experimentId}`;
}

export function rememberSelection(tweaks: Tweaking): void {
  if (tweaks.experimentId) {
    sessionStorage.setItem(selectionKey(tweaks), tweaks.presetVersion);
  }
}

function isInactiveAudioKey(tweaks: Tweaking, key: string, value: unknown): boolean {
  return !tweaks.valuesGroup.nameSpace[key] &&
    key.split(" / ").at(-1)?.startsWith("u_audio_") === true &&
    (typeof value === "string" || (typeof value === "object" && value !== null && "source" in value));
}

export function snapshot(tweaks: Tweaking, onlyDirty = false, useLiveValues = false): VariationSnapshot {
  // For any key a timeline is currently overriding, store its authored *base*
  // (the value before the override began), not the live preview — a saved
  // variation should capture the baseline look, not whatever the timeline
  // happens to be driving right now.
  const base = useLiveValues ? undefined : allTimelineOverrideBase(tweaks.sketch);
  const snap = (group: TweakGroup): Record<string, any> => {
    const ns = group.nameSpace as Record<string, any>;
    const out: Record<string, any> = {};
    for (const k in ns) {
      if (ns[k].used && !isRuntimeKey(ns, k)) {
        const authored = base?.has(k) ? base.get(k) : ns[k].value;
        if (onlyDirty && authored === ns[k].saved) continue;
        out[k] = authored;
      }
    }
    return out;
  };
  // Passes are sketch-scoped (the rig, not the look) — one value for the whole
  // sketch, stored only in `baseline.passes` (see commitTweaks), never per
  // variation, so switching variations never touches them.
  const sketch = snap(tweaks.valuesGroup);
  for (const [key, entry] of tweaks.inactiveAudioUniforms) {
    if (tweaks.valuesGroup.nameSpace[key] || entry.variation !== tweaks.presetVersion || entry.value === undefined) continue;
    if (onlyDirty && entry.value === entry.saved) continue;
    sketch[key] = entry.value;
  }
  return {
    sketch,
    timelines: tweaks.sketch?.snapshotTimelines?.map((tl) => tl.serialize()),
  };
}

export function tweaksFilePayload(
  tweaks: Tweaking,
  versions: Record<string, VariationSnapshot>,
): TweaksFile {
  const dumpBaseline = (group: TweakGroup): Record<string, any> => {
    const ns = group.nameSpace as Record<string, any>;
    const out: Record<string, any> = {};
    for (const k in ns) {
      if (ns[k].used && !isRuntimeKey(ns, k)) out[k] = ns[k].saved;
    }
    return out;
  };

  const baseline = dumpBaseline(tweaks.valuesGroup);
  for (const [key, { saved }] of tweaks.inactiveAudioUniforms) {
    if (!tweaks.valuesGroup.nameSpace[key] && saved !== undefined) baseline[key] = saved;
  }

  const nestedVariations: Record<string, VariationSnapshot> = {};
  for (const name in versions) {
    const snap = versions[name];
    nestedVariations[name] = {
      sketch: snap.sketch && nestFlat(snap.sketch),
      timelines: snap.timelines,
    };
  }

  return {
    main:
      tweaks.mainVariation && versions[tweaks.mainVariation]
        ? tweaks.mainVariation
        : tweaks.presetVersion,
    baseline: {
      ...tweaks.playbackSettings,
      sketch: nestFlat(baseline),
      passes: nestFlat(dumpBaseline(tweaks.passesGroup)),
      // Which timelines exist is sketch-scoped, so it rides in the baseline
      // rather than a variation: switching variation re-keyframes a
      // timeline, it never makes one appear or vanish. Only the ones added
      // as data are recorded — a timeline the sketch's code declares needs
      // no entry, and writing one would duplicate it on the next launch.
      timelines: tweaks.dataTimelines.length
        ? tweaks.dataTimelines.slice()
        : undefined,
      aspect: tweaks.sketchAspect ?? undefined,
      downsample: tweaks.sketchDownsample ?? undefined,
      twoPass: tweaks.sketchTwoPass || undefined,
      frameFeedback: tweaks.sketchFrameFeedback || undefined,
      fixedResolution: tweaks.canvas.fixedPassResolution,
      maxResolution: tweaks.canvas.maxResolution,
      // Omitted entirely when nothing is locked, so the common case leaves no
      // trace in the file (same rule as `timelines` above).
      locked: tweaks.lockedKeys.size
        ? [...tweaks.lockedKeys].sort()
        : undefined,
    },
    variations: nestedVariations,
  };
}

export function tweaksCopyPayload(tweaks: Tweaking): TweaksFile {
  const versions = { ...getVersions(tweaks) };
  if (tweaks.presetVersion) versions[tweaks.presetVersion] = snapshot(tweaks, false, true);
  const payload = tweaksFilePayload(tweaks, versions);
  const liveValues = (group: TweakGroup): Record<string, any> => {
    const ns = group.nameSpace as Record<string, any>;
    const out: Record<string, any> = {};
    for (const key in ns) {
      if (ns[key].used && !isRuntimeKey(ns, key)) out[key] = ns[key].value;
    }
    return nestFlat(out);
  };
  payload.main = tweaks.presetVersion || payload.main;
  const baseline = flattenNested(payload.baseline.sketch ?? {});
  for (const [key, entry] of tweaks.inactiveAudioUniforms) {
    if (entry.variation === tweaks.presetVersion && entry.value !== undefined) baseline[key] = entry.value;
  }
  payload.baseline.sketch = nestFlat({
    ...baseline,
    ...flattenNested(liveValues(tweaks.valuesGroup)),
  });
  payload.baseline.passes = liveValues(tweaks.passesGroup);
  return payload;
}

export async function saveNewSketch(
  tweaks: Tweaking,
  newId: string,
  files: Record<string, string>,
): Promise<void> {
  const versions = { ...getVersions(tweaks) };
  if (tweaks.presetVersion) versions[tweaks.presetVersion] = snapshot(tweaks);

  const res = await fetch("/api/copy-sketch", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      from: "default",
      to: newId,
      files,
      tweaks: tweaksFilePayload(tweaks, versions),
    }),
  });
  if (!res.ok) {
    const { error } = await res
      .json()
      .catch(() => ({ error: res.statusText }));
    throw new Error(String(error));
  }
}

export async function saveAutosaveSketch(
  tweaks: Tweaking,
  newId: string,
  files: Record<string, string>,
): Promise<void> {
  const versions = { ...getVersions(tweaks) };
  if (tweaks.presetVersion) versions[tweaks.presetVersion] = snapshot(tweaks);

  const res = await fetch("/api/copy-sketch", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      from: "default",
      to: newId,
      files,
      tweaks: tweaksFilePayload(tweaks, versions),
      overwrite: true,
    }),
  });
  if (!res.ok) {
    const { error } = await res
      .json()
      .catch(() => ({ error: res.statusText }));
    throw new Error(String(error));
  }
}

export async function commitTweaks(tweaks: Tweaking): Promise<void> {
  try {
    if (!tweaks.experimentId) return;
    if (await tweaks.materialize?.()) {
      const base = allTimelineOverrideBase(tweaks.sketch);
      for (const group of [tweaks.valuesGroup, tweaks.passesGroup]) {
        for (const key in group.nameSpace) {
          const prop = group.nameSpace[key];
          prop.saved = base.has(key) ? base.get(key) : prop.value;
        }
      }
      tweaks.savedLockedKeys = new Set(tweaks.lockedKeys);
      return;
    }
    const versions = getVersions(tweaks);
    versionSave(tweaks, versions, tweaks.presetVersion);

    const data = tweaksFilePayload(tweaks, versions);

    const res = await fetch("/api/save-tweaks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ experimentId: tweaks.experimentId, data }),
    });
    if (!res.ok) {
      const { error } = await res
        .json()
        .catch(() => ({ error: res.statusText }));
      throw new Error(String(error));
    }
    const base = allTimelineOverrideBase(tweaks.sketch);
    for (const group of [tweaks.valuesGroup, tweaks.passesGroup]) {
      for (const key in group.nameSpace) {
        const prop = group.nameSpace[key];
        prop.saved = base.has(key) ? base.get(key) : prop.value;
      }
    }
    // Here rather than in saveToFile: this is the one place the file is actually
    // written, so every route to it — SAVE, "+ variation", "set as main" — ends
    // with the lock baseline matching what is on disk. Only on a write that
    // succeeded, or a failed save would clear the unsaved marker and lose the
    // locks on the next reload.
    tweaks.savedLockedKeys = new Set(tweaks.lockedKeys);
  } finally {
    tweaks.commitInProgress = false;
  }
}

export function versionSave(
  tweaks: Tweaking,
  versions: Record<string, VariationSnapshot>,
  key: string,
): void {
  if (!key) return;
  versions[key] = snapshot(tweaks);
  sessionStorage.setItem(tweaks.VKEY, JSON.stringify(versions));
}

export function versionLoad(
  tweaks: Tweaking,
  versions: Record<string, VariationSnapshot>,
  key: string,
): void {
  const snap = versions[key];
  if (!snap) return;
  const loadNS = (
    ns: Record<string, any>,
    data: Record<string, any> | undefined,
  ) => {
    if (!data) return;
    for (const k in ns) {
      if (!ns[k].used) continue;
      const v = k in data ? data[k] : ns[k].default;
      ns[k].value = v;
      ns[k].saved = v;
    }
  };
  // Passes are sketch-scoped (loaded once in loadTweaksFile from
  // baseline.passes) — variation switches leave them untouched.
  loadNS(tweaks.valuesGroup.nameSpace as Record<string, any>, snap.sketch);
  for (const [name, entry] of tweaks.inactiveAudioUniforms) {
    entry.value = snap.sketch ? snap.sketch[name] : entry.saved;
    entry.variation = key;
  }
  for (const [name, value] of Object.entries(snap.sketch ?? {})) {
    if (!tweaks.inactiveAudioUniforms.has(name) && isInactiveAudioKey(tweaks, name, value)) {
      tweaks.inactiveAudioUniforms.set(name, { value, saved: undefined, variation: key });
    }
  }
  restoreTimelines(tweaks.sketch, snap.timelines ?? []);
}

export function switchVariation(tweaks: Tweaking, key: string): void {
  const versions = getVersions(tweaks);
  versionSave(tweaks, versions, tweaks.presetVersion);
  tweaks.presetVersion = key;
  versionLoad(tweaks, versions, key);
  rememberSelection(tweaks);
}

/**
 * How many lock changes are pending, for the panel's unsaved count.
 *
 * Locks ride the panel's SAVE/REVERT bar rather than committing on click, so
 * they need the same "differs from what is on disk" answer the tweak values get
 * from their own `saved` field — this is that comparison, counted in through
 * `panelActions.extraUnsaved`.
 */
export function locksDirty(tweaks: Tweaking): number {
  const { lockedKeys, savedLockedKeys } = tweaks;
  let n = 0;
  for (const k of lockedKeys) if (!savedLockedKeys.has(k)) n++;
  for (const k of savedLockedKeys) if (!lockedKeys.has(k)) n++;
  return n;
}

/** Put the lock set back to the last saved one — the REVERT half of the above. */
export function revertLocks(tweaks: Tweaking): void {
  tweaks.lockedKeys = new Set(tweaks.savedLockedKeys);
}

export function saveToFile(tweaks: Tweaking): void {
  const versions = getVersions(tweaks);
  versionSave(tweaks, versions, tweaks.presetVersion);
  if (!tweaks.commitInProgress) {
    tweaks.commitInProgress = true;
    setTimeout(() => void commitTweaks(tweaks), 0);
  }
}

export function setAsMain(tweaks: Tweaking): void {
  tweaks.mainVariation = tweaks.presetVersion;
  if (!tweaks.commitInProgress) {
    tweaks.commitInProgress = true;
    setTimeout(() => void commitTweaks(tweaks), 0);
  }
}

export function newVariationAction(tweaks: Tweaking): void {
  const versions = getVersions(tweaks);
  // Deliberately does NOT versionSave() the outgoing variation first (unlike
  // switchVariation) — branching off into a new variation should leave the one
  // being edited exactly as it last was saved/loaded, not overwrite it with
  // whatever's currently live. Only the new variation gets the current values.
  let n = 1;
  while (`variation ${n}` in versions) n++;
  const name = `variation ${n}`;
  versions[name] = snapshot(tweaks);
  setVersions(tweaks, versions);
  tweaks.presetVersion = name;
  versionLoad(tweaks, versions, name);
  rememberSelection(tweaks);
  GUI.Ref("@preset_version")(name);
  // Persist to tweaks.json now. Variations otherwise live only in sessionStorage
  // until an explicit SAVE, and loadTweaksFile() (run on every full page reload)
  // rebuilds them from the file — so a just-created variation, and the edits
  // captured into it, would be silently wiped by the next reload. The "+" button
  // is labelled "Save current as a new variation", so committing here matches
  // both the label and the user's expectation.
  if (!tweaks.commitInProgress) {
    tweaks.commitInProgress = true;
    setTimeout(() => void commitTweaks(tweaks), 0);
  }
}

export function deleteVariationAction(tweaks: Tweaking): void {
  const versions = getVersions(tweaks);
  const keys = Object.keys(versions);
  if (keys.length <= 1) return;
  const idx = keys.indexOf(tweaks.presetVersion);
  delete versions[tweaks.presetVersion];
  setVersions(tweaks, versions);
  const remaining = Object.keys(versions);
  const next = remaining[Math.max(0, idx - 1)] ?? remaining[0];
  if (tweaks.mainVariation === tweaks.presetVersion) tweaks.mainVariation = next;
  tweaks.presetVersion = next;
  versionLoad(tweaks, versions, next);
  rememberSelection(tweaks);
  GUI.Ref("@preset_version")(next);
}

export function presetNames(tweaks: Tweaking): string[] {
  return Object.keys(getVersions(tweaks));
}

export function prevPreset(tweaks: Tweaking): void {
  const list = presetNames(tweaks);
  if (list.length === 0) return;
  const idx = list.indexOf(tweaks.presetVersion);
  const newIdx = idx < 0 ? list.length - 1 : (idx - 1 + list.length) % list.length;
  switchVariation(tweaks, list[newIdx]);
  GUI.Ref("@preset_version")(tweaks.presetVersion);
}

export function nextPreset(tweaks: Tweaking): void {
  const list = presetNames(tweaks);
  if (list.length === 0) return;
  const idx = list.indexOf(tweaks.presetVersion);
  const newIdx = idx < 0 ? 0 : (idx + 1) % list.length;
  switchVariation(tweaks, list[newIdx]);
  GUI.Ref("@preset_version")(tweaks.presetVersion);
}
