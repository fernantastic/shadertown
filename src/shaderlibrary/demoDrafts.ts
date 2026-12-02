import site from "../../site.config.json" with { type: "json" };
import { demoDraft, type DemoDraft } from "./demoEditing";

export interface DemoDraftSnapshot {
  draft: DemoDraft;
  invalidDefaultDuration: string | null;
  invalidDurations: [string, string][];
  invalidFades: [string, string][];
}

export interface StoredDemoDraft {
  format: 1;
  baseVersion: number;
  savedAt: number;
  tabId: string;
  snapshot: DemoDraftSnapshot;
}

export class DemoDraftStore {
  readonly tabId: string;
  private prefix: string;

  constructor(username: string, id: string) {
    this.prefix = `${site.slug}_demo_draft:${encodeURIComponent(username)}:${id}:`;
    const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    let tabId = crypto.randomUUID() as string;
    try {
      if (navigation?.type === "reload" || navigation?.type === "back_forward") tabId = sessionStorage.getItem(`${site.slug}_demo_tab`) ?? tabId;
      sessionStorage.setItem(`${site.slug}_demo_tab`, tabId);
    } catch {}
    this.tabId = tabId;
  }

  read(): StoredDemoDraft | null {
    const records: StoredDemoDraft[] = [];
    try {
      for (let index = 0; index < localStorage.length; index++) {
        const key = localStorage.key(index)!;
        if (!key.startsWith(this.prefix)) continue;
        try {
          const data = JSON.parse(localStorage.getItem(key)!);
          if (data.format !== 1 || typeof data.tabId !== "string" || typeof data.baseVersion !== "number" || typeof data.savedAt !== "number" || !data.snapshot?.draft || !Array.isArray(data.snapshot.draft.items)) continue;
          const snapshot = data.snapshot;
          const pairs = (value: unknown) => Array.isArray(value) && value.every(pair => Array.isArray(pair) && pair.length === 2 && pair.every(entry => typeof entry === "string"));
          if (!pairs(snapshot.invalidDurations) || !pairs(snapshot.invalidFades) || (snapshot.invalidDefaultDuration !== null && typeof snapshot.invalidDefaultDuration !== "string")) continue;
          records.push({ ...data, snapshot: { ...snapshot, draft: demoDraft(snapshot.draft) } });
        } catch {}
      }
    } catch {}
    return records.sort((a, b) => Number(b.tabId === this.tabId) - Number(a.tabId === this.tabId) || b.savedAt - a.savedAt)[0] ?? null;
  }

  write(snapshot: DemoDraftSnapshot, baseVersion: number): boolean {
    try {
      localStorage.setItem(this.prefix + this.tabId, JSON.stringify({ format: 1, baseVersion, savedAt: Date.now(), tabId: this.tabId, snapshot } satisfies StoredDemoDraft));
      return true;
    } catch { return false; }
  }

  clear(record?: StoredDemoDraft): void {
    try {
      const key = this.prefix + (record?.tabId ?? this.tabId);
      if (record && JSON.parse(localStorage.getItem(key) ?? "null")?.savedAt !== record.savedAt) return;
      localStorage.removeItem(key);
    } catch {}
  }
}

export function chooseDemoDraft(record: StoredDemoDraft, editable: boolean): Promise<boolean> {
  return new Promise(resolve => {
    const dialog = document.createElement("dialog");
    dialog.className = "popup sketch-settings-popup";
    dialog.dataset.demoRecovery = "true";
    const heading = document.createElement("h2");
    heading.textContent = "Recover demo changes";
    const description = document.createElement("p");
    description.textContent = editable
      ? "A local draft is available from another tab or an earlier saved version. Restore it to replace the demo on your next save, or keep the saved version. Download your draft first if you want to keep both."
      : "Your unsaved draft is kept on this device, but you no longer have permission to save this demo. You can download your draft.";
    const download = document.createElement("button");
    download.textContent = "Download my draft";
    download.onclick = () => {
      const url = URL.createObjectURL(new Blob([JSON.stringify(record.snapshot, null, 2)], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = "demo-draft.json";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
    const restore = document.createElement("button");
    restore.textContent = "Restore my draft";
    restore.hidden = !editable;
    restore.onclick = () => { resolve(true); dialog.close(); };
    const saved = document.createElement("button");
    saved.textContent = "Use saved version";
    saved.onclick = () => { resolve(false); dialog.close(); };
    dialog.oncancel = event => event.preventDefault();
    dialog.append(heading, description, download, restore, saved);
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    document.body.append(dialog);
    dialog.showModal();
  });
}
