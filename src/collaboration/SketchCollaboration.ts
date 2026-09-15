import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import type * as Monaco from "monaco-editor";
import { newRoomInvite, type MultiuserRoomSummary, type OnlineUser } from "../online";
import type { TweaksFile } from "../shaderlibrary/tweaking/utils";

function colorFor(value: string): string {
  let hash = 0;
  for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
  return `hsl(${Math.abs(hash) % 360} 72% 62%)`;
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export class SketchCollaboration {
  readonly doc = new Y.Doc();
  readonly shader = this.doc.getText("shader");
  readonly uniforms = this.doc.getMap<number | number[]>("uniforms");
  private roomData = this.doc.getMap<string>("room");
  private provider: WebsocketProvider;
  private bindings = new Set<{ destroy(): void }>();
  private pointerTimer: number | undefined;
  private pointerIdleTimer: number | undefined;
  private pendingPointer: { x: number; y: number } | null | undefined;
  private presenceRoot: HTMLElement | null = null;
  private pointersRoot: HTMLElement | null = null;
  private cursorStyles: HTMLStyleElement | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private pointerMove: ((event: PointerEvent) => void) | null = null;
  private pointerLeave: (() => void) | null = null;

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
  }

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const timeout = window.setTimeout(() => reject(new Error("The room took too long to connect")), 12_000);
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
    const { MonacoBinding } = await import("y-monaco");
    const binding = new MonacoBinding(this.shader, model, new Set([editor]), this.provider.awareness);
    this.bindings.add(binding);
    const disposal = model.onWillDispose(() => {
      this.bindings.delete(binding);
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

  setTweaks(value: TweaksFile): void {
    const encoded = JSON.stringify(value);
    if (this.roomData.get("tweaks") !== encoded) this.roomData.set("tweaks", encoded);
  }

  setUniform(name: string, value: number | number[]): void {
    const next = Array.isArray(value) ? value.slice() : value;
    if (!sameValue(this.uniforms.get(name), next)) this.uniforms.set(name, next);
  }

  onUniforms(change: (names: string[]) => void): () => void {
    const observer = (event: Y.YMapEvent<number | number[]>) => change([...event.keysChanged]);
    this.uniforms.observe(observer);
    return () => this.uniforms.unobserve(observer);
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

  attachPresence(presenceRoot: HTMLElement, pointersRoot: HTMLElement, canvas: HTMLCanvasElement): void {
    this.presenceRoot = presenceRoot;
    this.pointersRoot = pointersRoot;
    this.canvas = canvas;
    this.cursorStyles = document.createElement("style");
    document.head.appendChild(this.cursorStyles);
    const render = () => this.renderPresence();
    this.provider.awareness.on("change", render);
    this.pointerMove = (event) => {
      const rect = canvas.getBoundingClientRect();
      this.queuePointer({
        x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
        y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
      });
    };
    this.pointerLeave = () => this.queuePointer(null);
    canvas.addEventListener("pointermove", this.pointerMove);
    canvas.addEventListener("pointerleave", this.pointerLeave);
    render();
  }

  private queuePointer(pointer: { x: number; y: number } | null): void {
    this.pendingPointer = pointer;
    window.clearTimeout(this.pointerIdleTimer);
    if (pointer) this.pointerIdleTimer = window.setTimeout(() => this.queuePointer(null), 1200);
    if (this.pointerTimer !== undefined) return;
    this.pointerTimer = window.setTimeout(() => {
      this.pointerTimer = undefined;
      const next = this.pendingPointer;
      this.pendingPointer = undefined;
      this.provider.awareness.setLocalStateField("pointer", next ?? null);
    }, 300);
  }

  private renderPresence(): void {
    if (!this.presenceRoot || !this.pointersRoot) return;
    const states = [...this.provider.awareness.getStates().entries()];
    const others = states.filter(([id]) => id !== this.doc.clientID);
    this.presenceRoot.replaceChildren();
    this.pointersRoot.replaceChildren();
    this.presenceRoot.hidden = states.length < 2 && !this.room.canInvite;
    if (!this.presenceRoot.hidden) {
      const count = document.createElement("span");
      count.textContent = `${states.length} people here`;
      this.presenceRoot.appendChild(count);
      if (this.room.canInvite) {
        const share = document.createElement("button");
        share.type = "button";
        share.textContent = "share room";
        share.addEventListener("click", async () => {
          try {
            const token = await newRoomInvite(this.room.id);
            const url = `${window.location.origin}/browse#join=${encodeURIComponent(this.room.id)}.${encodeURIComponent(token)}`;
            await navigator.clipboard.writeText(url);
            share.textContent = "link copied";
            window.setTimeout(() => { share.textContent = "share room"; }, 1800);
          } catch (cause) {
            share.textContent = cause instanceof Error ? cause.message : String(cause);
          }
        });
        this.presenceRoot.appendChild(share);
      }
      for (const [, state] of others) {
        const user = state.user as { name?: string; color?: string } | undefined;
        if (!user?.name) continue;
        const person = document.createElement("span");
        person.className = "room-person";
        person.textContent = user.name;
        person.style.setProperty("--room-person-color", user.color ?? "#fff");
        this.presenceRoot.appendChild(person);
      }
    }
    const styles: string[] = [];
    for (const [id, state] of others) {
      const user = state.user as { name?: string; color?: string } | undefined;
      const pointer = state.pointer as { x?: number; y?: number } | null | undefined;
      const color = user?.color ?? "#fff";
      const name = user?.name ?? "Student";
      styles.push(`.yRemoteSelection-${id}{background:color-mix(in srgb, ${color} 22%, transparent)}.yRemoteSelectionHead-${id}{border-left:2px solid ${color}}.yRemoteSelectionHead-${id}::after{content:${JSON.stringify(name)};background:${color}}`);
      if (typeof pointer?.x !== "number" || typeof pointer.y !== "number") continue;
      const element = document.createElement("div");
      element.className = "room-pointer";
      element.style.left = `${pointer.x * 100}%`;
      element.style.top = `${pointer.y * 100}%`;
      element.style.setProperty("--room-person-color", color);
      const label = document.createElement("span");
      label.textContent = name;
      element.appendChild(label);
      this.pointersRoot.appendChild(element);
    }
    if (this.cursorStyles) this.cursorStyles.textContent = styles.join("");
  }

  destroy(): void {
    window.clearTimeout(this.pointerTimer);
    window.clearTimeout(this.pointerIdleTimer);
    if (this.canvas && this.pointerMove) this.canvas.removeEventListener("pointermove", this.pointerMove);
    if (this.canvas && this.pointerLeave) this.canvas.removeEventListener("pointerleave", this.pointerLeave);
    for (const binding of this.bindings) binding.destroy();
    this.bindings.clear();
    this.provider.destroy();
    this.doc.destroy();
    this.cursorStyles?.remove();
    this.presenceRoot?.replaceChildren();
    this.pointersRoot?.replaceChildren();
  }
}
