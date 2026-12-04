import type { DemoRecord } from "../online";

export type DemoDraft = Pick<DemoRecord, "extraAudio" | "render" | "audio" | "title" | "note" | "category" | "visibility" | "editableBy" | "sectionId" | "className" | "defaultDuration" | "fadeInDuration" | "fadeOutDuration" | "items">;

export function demoDraft(demo: DemoDraft): DemoDraft {
  return structuredClone({
    render: demo.render ?? { aspect: null, downsample: null, fixedResolution: null },
    audio: demo.audio ?? null,
    extraAudio: [demo.extraAudio?.[0] ?? null, demo.extraAudio?.[1] ?? null],
    title: demo.title.trim().slice(0, 120) || "Untitled Demo",
    note: demo.note.slice(0, 4000),
    category: demo.category.trim().slice(0, 120),
    visibility: demo.visibility,
    editableBy: demo.editableBy,
    sectionId: demo.sectionId,
    className: demo.className.slice(0, 80),
    defaultDuration: demo.defaultDuration,
    fadeInDuration: demo.fadeInDuration ?? 0,
    fadeOutDuration: demo.fadeOutDuration ?? 0,
    items: demo.items.map(item => {
      const keyframes = Object.fromEntries(Object.entries(item.keyframes ?? {}).filter(([, frames]) => frames.length).sort(([a], [b]) => a.localeCompare(b)).map(([key, frames]) => [key, [...frames].sort((a, b) => a.time - b.time).map(frame => ({ id: frame.id, time: frame.time, value: frame.value, interpolation: frame.interpolation }))]));
      return { ...(item.downsample != null ? { downsample: item.downsample, ...(item.maxResolution !== undefined ? { maxResolution: item.maxResolution } : {}) } : {}), ...(item.mutedAudioUniforms?.length ? { mutedAudioUniforms: [...item.mutedAudioUniforms].sort() } : {}), ...(item.audioOverrides && Object.keys(item.audioOverrides).length ? { audioOverrides: structuredClone(item.audioOverrides) } : {}), ...(item.uniforms && Object.keys(item.uniforms).length ? { uniforms: structuredClone(item.uniforms) } : {}), id: item.id, sketchId: item.sketchId, duration: item.duration, ...((item.fadeInDuration ?? 0) > 0 ? { fadeInDuration: item.fadeInDuration } : {}), ...((item.fadeOutDuration ?? 0) > 0 ? { fadeOutDuration: item.fadeOutDuration } : {}), ...(Object.keys(keyframes).length ? { keyframes } : {}) };
    }),
  });
}

function signature(demo: DemoDraft): string {
  return JSON.stringify(demoDraft(demo));
}

function contentSignature(demo: DemoDraft): string {
  const draft = demoDraft(demo);
  return JSON.stringify([draft.items, draft.defaultDuration, draft.fadeInDuration, draft.fadeOutDuration, draft.audio, draft.extraAudio, draft.render]);
}

export class DemoEditing {
  private saved: string;
  private savedContent: string;

  constructor(demo: DemoDraft) {
    this.saved = signature(demo);
    this.savedContent = contentSignature(demo);
  }

  dirty(demo: DemoDraft): boolean {
    return signature(demo) !== this.saved;
  }

  contentDirty(demo: DemoDraft): boolean {
    return contentSignature(demo) !== this.savedContent;
  }

  matches(a: DemoDraft, b: DemoDraft): boolean {
    return signature(a) === signature(b);
  }

  accept(submitted: DemoDraft, response: DemoDraft): void {
    if (!this.matches(submitted, response)) throw new Error("The server did not preserve the demo changes, including keyframes. Your draft is still unsaved. Check that this app is connected to the updated backend.");
    this.saved = signature(response);
    this.savedContent = contentSignature(response);
  }
}
