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
  description: string;
  minimumPieces?: number;
}

export const showcaseDemoCompletionMessage = "showcase-demo-completion";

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
  title: string;
  ownerName: string;
  updatedAt: string;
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
}

export const defaultShowcaseSettings: ShowcaseSettings = { itemDuration: 10, momentDuration: 30 };

export function validShowcaseDuration(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 1 && value <= 86400;
}

export interface PublicShowcaseItem {
  kind: ShareKind;
  id: string;
  shortId: string;
  title: string;
  ownerName: string;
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
