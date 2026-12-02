import { isShowcasePlaybackSlug, type ShareKind } from "./publicLinks";
import { visualAspectOptions } from "./shaderlibrary/visualSettings";

export type ShowcaseAspect = number | "adapt";

export const showcaseQualityOptions = [0.8, 0.6, 0.5] as const;

export function validShowcaseAspect(value: unknown): value is ShowcaseAspect {
  return value === "adapt" || visualAspectOptions.some(([ratio]) => ratio === value);
}

export function validShowcaseQuality(value: unknown): value is number {
  return showcaseQualityOptions.some(quality => quality === value);
}

export function showcaseFrameOverrides(params: URLSearchParams): { aspect?: ShowcaseAspect; quality?: number } {
  if (!params.has("kiosk") || !isShowcasePlaybackSlug(params.get("public"))) return {};
  const aspectParam = params.get("aspect");
  const aspect = aspectParam === "adapt" ? aspectParam : Number(aspectParam);
  const quality = Number(params.get("quality"));
  return {
    aspect: validShowcaseAspect(aspect) ? aspect : undefined,
    quality: validShowcaseQuality(quality) ? quality : undefined,
  };
}

export interface ShowcaseMoment {
  id: string;
  title: string;
  label?: string;
  description: string;
  minimumPieces?: number;
}

export const showcaseDemoCompletionMessage = "showcase-demo-completion";
export const showcaseDemoProgressMessage = "showcase-demo-progress";

export interface ShowcaseQueueEntry {
  kind: ShareKind | "moment";
  id: string;
  skipped?: boolean;
  aspect?: ShowcaseAspect;
  quality?: number;
}

export interface ShowcaseCatalogItem {
  kind: ShareKind;
  id: string;
  shortId?: string;
  hasVideo?: boolean;
  title: string;
  ownerName: string;
  updatedAt: string;
  sectionId: string | null;
  sectionName: string | null;
  playbackDuration: number | null;
  owned: boolean;
  visibility: "private" | "class" | "professor";
  editableBy: "only_me" | "everyone";
  sourceSketchTitle: string | null;
  category: string;
  thumbnailUrl: string;
}

export interface ShowcaseSettings {
  itemDuration: number;
  momentDuration: number;
  playDemoVideo: boolean;
}

export const defaultShowcaseSettings: ShowcaseSettings = { itemDuration: 10, momentDuration: 30, playDemoVideo: false };

export function validShowcaseDuration(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 1 && value <= 86400;
}

export interface PublicShowcaseItem {
  publicToken?: string;
  kind: ShareKind;
  id: string;
  shortId: string;
  hasVideo?: boolean;
  hasStreamVideo?: boolean;
  title: string;
  ownerName: string;
  ownerUsername: string;
  sectionId: string | null;
  sectionName: string | null;
  note: string;
  thumbnailUrl: string;
  aspect?: ShowcaseAspect;
  quality?: number;
}

export interface PublicShowcaseGroup {
  moment: ShowcaseMoment | null;
  items: PublicShowcaseItem[];
}

export interface PublicShowcase {
  settings: ShowcaseSettings;
  groups: PublicShowcaseGroup[];
}

export interface ShowcaseConfig {
  version: number;
  moments: ShowcaseMoment[];
  queue: ShowcaseQueueEntry[];
  settings: ShowcaseSettings;
}

export function showcaseEntryKey(entry: ShowcaseQueueEntry): string {
  return `${entry.kind}:${entry.id}`;
}

export function shuffleShowcaseItems<T>(items: readonly T[]): T[] {
  const shuffled = [...items];
  for (let index = shuffled.length - 1; index > 0; index--) {
    const swap = Math.floor(Math.random() * (index + 1));
    [shuffled[index], shuffled[swap]] = [shuffled[swap], shuffled[index]];
  }
  return shuffled;
}

export function interleaveShowcaseItemsBySection<T extends { sectionId: string | null; sectionName: string | null }>(items: readonly T[]): T[] {
  const sections = new Map<string, { id: string | null; name: string; items: T[] }>();
  for (const item of items) {
    const key = item.sectionId ?? "";
    let section = sections.get(key);
    if (!section) {
      section = { id: item.sectionId, name: item.sectionName ?? "", items: [] };
      sections.set(key, section);
    }
    section.items.push(item);
  }
  const ordered = [...sections.values()]
    .sort((a, b) => {
      if (a.id === null) return b.id === null ? 0 : 1;
      if (b.id === null) return -1;
      return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
    })
    .map(section => shuffleShowcaseItems(section.items));
  const result: T[] = [];
  for (let index = 0; ordered.some(section => index < section.length); index++) {
    for (const section of ordered) {
      if (index < section.length) result.push(section[index]);
    }
  }
  return result;
}
