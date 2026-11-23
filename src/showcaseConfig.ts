import type { ShareKind } from "./publicLinks";

export interface ShowcaseMoment {
  id: string;
  title: string;
  description: string;
}

export interface ShowcaseQueueEntry {
  kind: ShareKind | "moment";
  id: string;
  skipped?: boolean;
}

export interface ShowcaseCatalogItem {
  kind: ShareKind;
  id: string;
  title: string;
  ownerName: string;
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
