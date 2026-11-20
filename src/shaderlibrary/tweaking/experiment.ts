import { normalizeSketchPlayback } from "../sketchSettings";
import { createTweaks, Float } from "../thirdparty/tweaks/tweaks/tweaks";
import type { TweakGroup } from "../thirdparty/tweaks/tweaks/tweaks";
import type { Experiment } from "../Experiment";
import type { ShaderCanvas } from "../ShaderCanvas";
import { UniformParser, type UniformMeta } from "../UniformParser";
import { Color } from "../utils/tweakTypes";
import type { Tweaking } from "./Tweaking";
import {
  buildGroup,
  clearGroup,
  mergeSchemas,
  tweaksFileFor,
} from "./utils";

type GroupValueState = Record<string, { value: any; saved: any }>;

function snapshotGroupState(group?: TweakGroup): GroupValueState {
  const ns = group?.nameSpace as Record<string, any> | undefined;
  const out: GroupValueState = {};
  if (!ns) return out;
  for (const key in ns) {
    out[key] = { value: ns[key].value, saved: ns[key].saved };
  }
  return out;
}

function restoreGroupState(group: TweakGroup, previous: GroupValueState): void {
  const ns = group.nameSpace as Record<string, any>;
  for (const key in previous) {
    if (!ns[key]) continue;
    ns[key].value = previous[key].value;
    ns[key].saved = previous[key].saved;
  }
}

export function markRuntime(tweaks: Tweaking, key: string): void {
  const ns = tweaks.valuesGroup?.nameSpace as Record<string, any> | undefined;
  if (ns?.[key]) ns[key].isRuntime = true;
}

export function isRuntimeKey(ns: Record<string, any>, key: string): boolean {
  return !!ns[key]?.isRuntime;
}

export function runtimeKeys(tweaks: Tweaking): string[] {
  const ns = tweaks.valuesGroup?.nameSpace as Record<string, any> | undefined;
  if (!ns) return [];
  return Object.keys(ns).filter((key) => isRuntimeKey(ns, key));
}

function addRuntimeUniform(tweaks: Tweaking, m: UniformMeta): void {
  const axes = ["x", "y", "z", "w"];
  if (m.isColor) {
    const key = `${m.folder} / ${m.name}`;
    tweaks.valuesGroup.add(key, Color(m.defaultValue));
    markRuntime(tweaks, key);
  } else if (m.components === 1) {
    const key = `${m.folder} / ${m.name}`;
    tweaks.valuesGroup.add(key, Float(m.defaultValue[0] ?? 0, m.min, m.max));
    markRuntime(tweaks, key);
  } else {
    for (let i = 0; i < m.components; i++) {
      const key = `${m.folder} / ${m.name}.${axes[i]}`;
      tweaks.valuesGroup.add(key, Float(m.defaultValue[i] ?? 0, m.min, m.max));
      markRuntime(tweaks, key);
    }
  }
}

export function onCanvasNewUniform(
  tweaks: Tweaking,
  name: string,
  values: number[],
): void {
  if (!tweaks.valuesGroup) return;
  const ns = tweaks.valuesGroup.nameSpace as Record<string, any>;
  const axes = ["x", "y", "z", "w"];
  const n = Math.min(values.length, 4);
  for (let i = 0; i < n; i++) {
    const key = n > 1 ? `Auto / ${name}.${axes[i]}` : `Auto / ${name}`;
    if (key in ns) continue;
    tweaks.valuesGroup.add(key, Float(values[i] ?? 0, 0, 1));
    markRuntime(tweaks, key);
  }
}

export function syncAutoRuntimeUniforms(tweaks: Tweaking): void {
  const canvas = tweaks.canvas;
  if (!canvas || !tweaks.valuesGroup) return;
  const ns = tweaks.valuesGroup.nameSpace as Record<string, any>;
  const axes = ["x", "y", "z", "w"];
  for (const [name, values] of canvas.getPendingUniforms()) {
    const n = Math.min(values.length, 4);
    for (let i = 0; i < n; i++) {
      const key = n > 1 ? `Auto / ${name}.${axes[i]}` : `Auto / ${name}`;
      const prop = ns[key];
      if (prop?.isRuntime && typeof values[i] === "number") {
        prop.value = values[i];
      }
    }
  }
}

export async function configureUniformGroup(
  tweaks: Tweaking,
  preserveExisting: boolean,
): Promise<void> {
  const previous = preserveExisting
    ? snapshotGroupState(tweaks.valuesGroup)
    : {};
  const { canvas, sketch, experimentId } = tweaks;
  const parser = new UniformParser(canvas.resolvedSource || "");

  // Timelines added from the sketch tab live in tweaks.json instead of in the
  // sketch's code. They have to be instantiated *here*, before the schema is
  // assembled from tweakSources below — addSnapshotTimeline registers the
  // timeline as a tweak source, and one created after this point would never
  // reach the group and so would render no controls.
  const file = await tweaksFileFor(experimentId);
  // Only seed from the file on a fresh launch. This runs again on every
  // shader recompile (refreshShaderUniforms passes preserveExisting), and
  // re-reading the file there would discard a timeline just added from the
  // sketch tab — which is exactly what happens between adding one and saving.
  if (!preserveExisting) {
    tweaks.dataTimelines = (file?.baseline?.timelines ?? []).slice();
    tweaks.sketchAspect = file?.baseline?.aspect ?? null;
    tweaks.playbackSettings = normalizeSketchPlayback(file?.baseline);
    canvas.playbackSettings = tweaks.playbackSettings;
    tweaks.sketchDownsample = file?.baseline?.downsample ?? null;
    tweaks.sketchTwoPass = file?.baseline?.twoPass ?? false;
    tweaks.sketchFrameFeedback = file?.baseline?.frameFeedback ?? false;
    canvas.fixedPassResolution = file?.baseline?.fixedResolution ?? null;
    canvas.maxResolution = file?.baseline?.maxResolution === null ? null : file?.baseline?.maxResolution ?? 1920;
    // Same "fresh launch only" reasoning as the timelines above: a recompile
    // re-runs this, and re-reading the file would drop locks toggled since.
    // Both sets, so a sketch opens clean rather than showing the locks it was
    // just loaded with as unsaved changes (see locksDirty).
    tweaks.lockedKeys = new Set(file?.baseline?.locked ?? []);
    tweaks.savedLockedKeys = new Set(tweaks.lockedKeys);
  }
  for (const def of tweaks.dataTimelines) {
    if (sketch.snapshotTimelines.some((tl) => tl.id === def.id)) continue;
    const tl = sketch.addSnapshotTimeline(def.id, {
      duration: def.duration,
      mode: def.mode as never,
    });
    // A timeline's values only reach the group while the sketch declares
    // intent by calling apply() each frame. Nothing in the sketch's code is
    // going to do that for a timeline its code never mentions, so one added
    // from the sketch tab applies itself unless it was explicitly switched
    // off — otherwise it would sit there keyframable but inert.
    tl.apply(def.active !== false);
    if (typeof def.weight === "number") tl.weight = def.weight;
  }

  for (const spec of sketch.extraUniforms) parser.addUniform(spec);
  const schema = mergeSchemas(
    parser.schema(),
    sketch.tweaks?.() ?? {},
    ...sketch.tweakSources.map((s) => s.tweaks()),
  );

  tweaks.dynamicUniforms.clear();
  for (const m of parser.dynamic) {
    if (m.plot) tweaks.dynamicUniforms.set(m.name, true);
  }

  tweaks.valuesGroup = createTweaks(`sketch:${experimentId}`);
  clearGroup(tweaks.valuesGroup);
  tweaks.valueFolders = buildGroup(tweaks.valuesGroup, schema);

  tweaks.debugPlotTargets.clear();
  tweaks.watchState = {};
  for (const key of tweaks.watchedKeys) tweaks.watchState[key] = true;
  for (const m of parser.runtimeMetas()) addRuntimeUniform(tweaks, m);
  if (preserveExisting) {
    const activeAudioKeys = new Set(parser.textures
      .filter(texture => texture.name.startsWith("u_audio_"))
      .map(texture => `${texture.folder} / ${texture.name}`));
    for (const texture of sketch.uniformParser?.textures ?? []) {
      if (!texture.name.startsWith("u_audio_")) continue;
      const key = `${texture.folder} / ${texture.name}`;
      if (!activeAudioKeys.has(key) && previous[key]) {
        tweaks.inactiveAudioUniforms.set(key, { ...previous[key], variation: tweaks.presetVersion });
      }
    }

    for (const key of activeAudioKeys) {
      if (previous[key]) continue;
      const inactive = tweaks.inactiveAudioUniforms.get(key);
      if (inactive?.value !== undefined) {
        previous[key] = { value: inactive.value, saved: inactive.saved ?? inactive.value };
      }
      tweaks.inactiveAudioUniforms.delete(key);
    }
    restoreGroupState(tweaks.valuesGroup, previous);
  }

  tweaks.debugFunctions = parser.debugFunctions;
  tweaks.debugFuncTargets.clear();

  canvas.clearAutoUniforms();
  canvas.onNewUniform((name, values) =>
    onCanvasNewUniform(tweaks, name, values),
  );

  // Annotated uniforms (`// 6.0 [1, 24]`) are a sketch declaring controls in
  // the shader, and are enough on their own: without this term a sketch whose
  // only tweakables are annotated uniforms never binds, so every one of them
  // sits at 0 no matter what default it declared.
  const hasCustomTweaks =
    !!sketch.uniformParser ||
    parser.textures.some(texture => texture.name.startsWith("u_audio_")) ||
    parser.metas.some((m) => m.annotated) ||
    file !== null ||
    !!sketch.tweaks ||
    sketch.tweakSources.length > 0 ||
    sketch.extraUniforms.length > 0;
  if (hasCustomTweaks) sketch.bindTweaks(canvas, parser);
}

export async function launchExperiment(
  tweaks: Tweaking,
  sketch: Experiment,
  canvas: ShaderCanvas,
  experimentId = "",
): Promise<void> {
  tweaks.sketch = sketch;
  tweaks.canvas = canvas;
  tweaks.experimentId = experimentId;
  tweaks.inactiveAudioUniforms.clear();

  await configureUniformGroup(tweaks, false);

  tweaks.passesGroup = createTweaks(`passes:${experimentId}`);
  clearGroup(tweaks.passesGroup);
  tweaks.passFolders = buildGroup(tweaks.passesGroup, canvas.passesSchema());

  sketch.tweakGroup = tweaks.valuesGroup;
  sketch.passesGroup = tweaks.passesGroup;

  tweaks.debugRenderFn = () => tweaks.renderDebugControls(canvas);
  tweaks.presetVersion = "";
  await tweaks.loadTweaksFile(experimentId);
}

export async function refreshShaderUniforms(tweaks: Tweaking): Promise<void> {
  if (!tweaks.sketch || !tweaks.canvas) return;
  await configureUniformGroup(tweaks, true);
  tweaks.sketch.tweakGroup = tweaks.valuesGroup;
  tweaks.scrollRestoredTab = null;
}
