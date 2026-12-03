import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import type * as Monaco from "monaco-editor";
import { saveRevision, type MultiuserRoomSummary, type OnlineUser } from "../online";
import type { TweaksFile } from "../shaderlibrary/tweaking/utils";

export type CollaborativeValue = number | number[] | string | boolean;

export interface CollaborativeRoomMetadata {
  title: string;
  note: string;
  category: string;
  className: string;
  sectionId: string | null;
  visibility: "private" | "class" | "professor";
}

function colorFor(value: string): string {
  let hash = 0;
  for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
  return `hsl(${Math.abs(hash) % 360} 72% 62%)`;
}

function roomColorClass(value: number): string {
  return `room-color-${Math.abs(value) % 6}`;
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export class SketchCollaboration {
  readonly doc = new Y.Doc();
  readonly shader = this.doc.getText("shader");
  readonly uniforms = this.doc.getMap<number | number[]>("uniforms");
  readonly controls = this.doc.getMap<CollaborativeValue>("controls");
  private roomData = this.doc.getMap<string>("room");
  private provider: WebsocketProvider;
  private bindings = new Set<{ destroy(): void }>();
  private pointerIdleTimer: number | undefined;
  private pendingPointer: string | null | undefined;
  private presenceRoot: HTMLElement | null = null;
  private pointersRoot: HTMLElement | null = null;
  private pointerMove: ((event: PointerEvent) => void) | null = null;
  private pointerDown: ((event: PointerEvent) => void) | null = null;
  private pointerUp: (() => void) | null = null;
  private pointerLeave: (() => void) | null = null;
  private pointerFrame: number | undefined;
  private pointerInteraction = false;
  private pointerInteractionTimer: number | undefined;
  private pointerTargetSelector = "";
  private activeTargets = new Map<number, HTMLElement>();
  private renderPagePresence: (() => void) | null = null;
  /** True while a transaction received from another Yjs client is being
   * applied to Monaco. Consumers use this to preserve browser-local UI (for
   * example the code scrubber) across unrelated collaborative edits. */
  private checkpointTimer: ReturnType<typeof setTimeout> | undefined;
  private applyingRemoteTransaction = false;
  private remoteTransactionGeneration = 0;

  constructor(readonly room: MultiuserRoomSummary, readonly user: OnlineUser) {
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    this.provider = new WebsocketProvider(`${protocol}//${window.location.host}/api/rooms/live`, room.id, this.doc, {
      connect: false,
      disableBc: true,
    });
    this.provider.awareness.setLocalStateField("user", {
      id: user.username,
      name: user.displayName,
      color: colorFor(user.username),
    });
    this.doc.on("beforeTransaction", this.beforeTransaction);
    this.doc.on("afterTransaction", this.afterTransaction);
    if (room.id.startsWith("space~")) this.doc.on("update", this.queueCheckpoint);
  }

  private queueCheckpoint = (_update: Uint8Array, origin: unknown) => {
    if (origin === this.provider || this.checkpointTimer !== undefined) return;
    this.checkpointTimer = setTimeout(() => {
      this.checkpointTimer = undefined;
      if (this.provider.synced) void saveRevision(this.room.id, { kind: "autosave", action: "collaboration_snapshot" }).catch(() => {});
    }, 30_000);
  };

  private beforeTransaction = (transaction: Y.Transaction): void => {
    this.remoteTransactionGeneration++;
    // y-monaco always uses its binding as the origin of a local editor edit.
    // y-websocket origins vary by version and may even report `local: true`,
    // so classify every non-binding document origin as remote for the brief
    // period in which it can mutate the bound Monaco model.
    const fromLocalEditor = [...this.bindings].some(
      (binding) => transaction.origin === binding,
    );
    this.applyingRemoteTransaction = !fromLocalEditor;
  };

  private afterTransaction = (): void => {
    const generation = this.remoteTransactionGeneration;
    // Monaco/y-monaco may deliver resulting content and restored-selection
    // notifications just after Yjs' own afterTransaction hook. Keep a short
    // grace period, but do not let an older timer clear a newer transaction's
    // marker.
    window.setTimeout(() => {
      if (generation === this.remoteTransactionGeneration) {
        this.applyingRemoteTransaction = false;
      }
    }, 500);
  };

  isApplyingRemoteChange(): boolean {
    return this.applyingRemoteTransaction;
  }

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        this.provider.off("sync", synced);
        reject(new Error("The room took too long to connect"));
      }, this.room.id.startsWith("space~") ? 25_000 : 12_000);
      const synced = (value: boolean) => {
        if (!value) return;
        window.clearTimeout(timeout);
        this.provider.off("sync", synced);
        resolve();
      };
      this.provider.on("sync", synced);
      this.provider.connect();
    });
  }

  async bindModel(
    model: Monaco.editor.ITextModel,
    editor: Monaco.editor.IStandaloneCodeEditor,
  ): Promise<void> {
    if (model.isDisposed()) return;
    const { MonacoBinding } = await import("y-monaco");
    if (model.isDisposed()) return;
    let binding: { destroy(): void };
    try {
      binding = new MonacoBinding(this.shader, model, new Set([editor]), this.provider.awareness);
    } catch (cause) {
      if (model.isDisposed() && cause instanceof Error && cause.message === "Model is disposed!") return;
      throw cause;
    }
    this.bindings.add(binding);
    const disposal = model.onWillDispose(() => {
      this.bindings.delete(binding);
      binding.destroy();
      disposal.dispose();
    });
  }

  getTweaks(): TweaksFile | null {
    try {
      const value = this.roomData.get("tweaks");
      return value ? JSON.parse(value) as TweaksFile : null;
    } catch {
      return null;
    }
  }

  getMetadata(): CollaborativeRoomMetadata | null {
    try {
      const value = this.roomData.get("metadata");
      return value ? JSON.parse(value) as CollaborativeRoomMetadata : null;
    } catch {
      return null;
    }
  }

  setTweaks(value: TweaksFile): void {
    const encoded = JSON.stringify(value);
    if (this.roomData.get("tweaks") !== encoded) this.roomData.set("tweaks", encoded);
  }

  setMetadata(value: CollaborativeRoomMetadata): void {
    const encoded = JSON.stringify(value);
    if (this.roomData.get("metadata") !== encoded) this.roomData.set("metadata", encoded);
  }

  setUniform(name: string, value: number | number[]): void {
    const next = Array.isArray(value) ? value.slice() : value;
    if (!sameValue(this.uniforms.get(name), next)) this.uniforms.set(name, next);
  }

  setControl(name: string, value: CollaborativeValue): void {
    const next = Array.isArray(value) ? value.slice() : value;
    if (!sameValue(this.controls.get(name), next)) this.controls.set(name, next);
  }

  onUniforms(change: (names: string[]) => void): () => void {
    const observer = (event: Y.YMapEvent<number | number[]>) => change([...event.keysChanged]);
    this.uniforms.observe(observer);
    return () => this.uniforms.unobserve(observer);
  }

  onControls(change: (names: string[]) => void): () => void {
    const observer = (event: Y.YMapEvent<CollaborativeValue>) => change([...event.keysChanged]);
    this.controls.observe(observer);
    return () => this.controls.unobserve(observer);
  }

  onShader(change: (source: string) => void): () => void {
    const observer = () => change(this.shader.toString());
    this.shader.observe(observer);
    return () => this.shader.unobserve(observer);
  }

  onTweaks(change: (value: TweaksFile) => void): () => void {
    const observer = (event: Y.YMapEvent<string>) => {
      if (!event.keysChanged.has("tweaks")) return;
      const value = this.getTweaks();
      if (value) change(value);
    };
    this.roomData.observe(observer);
    return () => this.roomData.unobserve(observer);
  }

  onMetadata(change: (value: CollaborativeRoomMetadata) => void): () => void {
    const observer = (event: Y.YMapEvent<string>) => {
      if (!event.keysChanged.has("metadata")) return;
      const value = this.getMetadata();
      if (value) change(value);
    };
    this.roomData.observe(observer);
    return () => this.roomData.unobserve(observer);
  }

  attachPresence(presenceRoot: HTMLElement, pointersRoot: HTMLElement): void {
    this.presenceRoot = presenceRoot;
    this.pointersRoot = pointersRoot;
    const render = () => this.renderPresence();
    this.provider.awareness.on("change", render);
    this.pointerMove = (event) => {
      if (!this.pointerInteraction) return;
      void event;
      this.queuePointer(this.pointerTargetSelector);
    };
    this.pointerDown = (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target?.closest("#dev-panel")) return;
      const interaction = this.interactionElement(target);
      if (!interaction) return;
      const button = target.closest("button");
      this.pointerTargetSelector = this.selectorFor(interaction);
      this.pointerInteraction = true;
      window.clearTimeout(this.pointerInteractionTimer);
      this.pointerInteractionTimer = undefined;
      if (button) {
        this.pointerInteractionTimer = window.setTimeout(() => {
          this.pointerInteractionTimer = undefined;
          this.pointerInteraction = false;
          this.queuePointer(null);
        }, 1000);
      }
      this.queuePointer(this.pointerTargetSelector);
    };
    this.pointerUp = () => {
      if (this.pointerInteractionTimer === undefined) {
        this.pointerInteraction = false;
        this.pointerTargetSelector = "";
        this.queuePointer(null);
      }
    };
    this.pointerLeave = () => {
      this.pointerInteraction = false;
      this.pointerTargetSelector = "";
      this.queuePointer(null);
    };
    window.addEventListener("pointermove", this.pointerMove);
    window.addEventListener("pointerdown", this.pointerDown);
    window.addEventListener("pointerup", this.pointerUp);
    window.addEventListener("pointercancel", this.pointerUp);
    window.addEventListener("blur", this.pointerLeave);
    this.renderPagePresence = () => this.renderPresence();
    window.addEventListener("resize", this.renderPagePresence);
    window.addEventListener("scroll", this.renderPagePresence, true);
    render();
  }

  private interactionElement(target: Element): Element | null {
    const control = target.closest("button, input, select, textarea, .slider, .number_row, .texture_picker");
    if (!control || !control.closest("#dev-panel")) return null;
    return control.matches("button, input, select, textarea") ? control : control.closest(".texture_picker, .slider, .number_row") ?? control;
  }

  private selectorFor(element: Element): string {
    const parts: string[] = [];
    let current: Element | null = element;
    const root = document.getElementById("dev-panel");
    while (current && current !== root) {
      if (current.id) {
        parts.unshift(`#${CSS.escape(current.id)}`);
        break;
      }
      const parent = current.parentElement;
      if (!parent) break;
      const siblings = [...parent.children].filter((child) => child.tagName === current!.tagName);
      parts.unshift(`${current.tagName.toLowerCase()}:nth-of-type(${siblings.indexOf(current) + 1})`);
      current = parent;
    }
    return `#dev-panel ${parts.join(" > ")}`;
  }

  private queuePointer(selector: string | null): void {
    this.pendingPointer = selector;
    window.clearTimeout(this.pointerIdleTimer);
    if (selector && this.pointerInteraction) this.pointerIdleTimer = window.setTimeout(() => this.queuePointer(null), 1200);
    if (this.pointerFrame !== undefined) return;
    this.pointerFrame = window.setTimeout(() => {
      this.pointerFrame = undefined;
      const next = this.pendingPointer;
      this.pendingPointer = undefined;
      this.provider.awareness.setLocalStateField("pointer", next ? { selector: next } : null);
    }, 250);
  }

  private renderPresence(): void {
    if (!this.presenceRoot || !this.pointersRoot) return;
    const states = [...this.provider.awareness.getStates().entries()];
    const others = states.filter(([id]) => id !== this.doc.clientID);
    this.presenceRoot.replaceChildren();
    this.pointersRoot.replaceChildren();
    for (const target of this.activeTargets.values()) {
      target.classList.remove("room-active-other");
      for (let i = 0; i < 6; i++) target.classList.remove(`room-color-${i}`);
    }
    this.activeTargets.clear();
    this.presenceRoot.hidden = states.length === 0;
    if (!this.presenceRoot.hidden) {
      const count = document.createElement("span");
      count.textContent = `${states.length} people here`;
      this.presenceRoot.appendChild(count);
      for (const [id, state] of states) {
        const user = state.user as { name?: string; color?: string } | undefined;
        if (!user?.name) continue;
        const person = document.createElement("span");
        person.className = `room-person ${roomColorClass(id)}`;
        person.textContent = user.name;
        this.presenceRoot.appendChild(person);
      }
    }
    for (const [id, state] of others) {
      const user = state.user as { name?: string; color?: string } | undefined;
      const pointer = state.pointer as { selector?: string } | null | undefined;
      const name = user?.name ?? "Student";
      if (!pointer?.selector) continue;
      let target: Element | null = null;
      try {
        target = document.querySelector(pointer.selector);
      } catch {
        target = null;
      }
      if (!target) continue;
      target.classList.add("room-active-other");
      const targetElement = target as HTMLElement;
      targetElement.classList.add(roomColorClass(id));
      this.activeTargets.set(id, targetElement);
      const rect = target.getBoundingClientRect();
      const element = document.createElement("div");
      element.className = `room-pointer ${roomColorClass(id)}`;
      const label = document.createElement("span");
      label.textContent = name;
      element.appendChild(label);
      this.pointersRoot.appendChild(element);
      const labelRect = label.getBoundingClientRect();
      const width = labelRect.width + 8;
      const height = Math.max(labelRect.height, 16);
      const margin = 4;
      const left = Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin));
      const below = rect.bottom + margin;
      const top = below + height <= window.innerHeight - margin ? below : Math.max(margin, rect.top - height - margin);
      element.style.setProperty("--left", `${left}px`);
      element.style.setProperty("--top", `${top}px`);
    }
  }

  destroy(): void {
    clearTimeout(this.checkpointTimer);
    this.doc.off("update", this.queueCheckpoint);
    window.clearTimeout(this.pointerIdleTimer);
    window.clearTimeout(this.pointerInteractionTimer);
    if (this.pointerFrame !== undefined) window.clearTimeout(this.pointerFrame);
    if (this.pointerMove) window.removeEventListener("pointermove", this.pointerMove);
    if (this.pointerDown) window.removeEventListener("pointerdown", this.pointerDown);
    if (this.pointerUp) {
      window.removeEventListener("pointerup", this.pointerUp);
      window.removeEventListener("pointercancel", this.pointerUp);
    }
    if (this.pointerLeave) window.removeEventListener("blur", this.pointerLeave);
    if (this.renderPagePresence) {
      window.removeEventListener("resize", this.renderPagePresence);
      window.removeEventListener("scroll", this.renderPagePresence, true);
    }
    for (const target of this.activeTargets.values()) {
      target.classList.remove("room-active-other");
      for (let i = 0; i < 6; i++) target.classList.remove(`room-color-${i}`);
    }
    this.activeTargets.clear();
    for (const binding of this.bindings) binding.destroy();
    this.bindings.clear();
    this.doc.off("beforeTransaction", this.beforeTransaction);
    this.doc.off("afterTransaction", this.afterTransaction);
    this.provider.destroy();
    this.doc.destroy();
    this.presenceRoot?.replaceChildren();
    this.pointersRoot?.replaceChildren();
  }
}
