import { createInteraction, KEY_CODES, type Interaction } from "./Interaction";
export type PointerPos = { x: number; y: number };
export type DragEvent = {
  x: number;
  y: number;
  dx: number;
  dy: number;
};

export const SCROLL_UNITS_PER_PIXEL = -0.0012;

export type PointerData = {
  pos: PointerPos;
  isDown: boolean;
  /** `isDown` as of the last `Input.update()` snapshot (i.e. last frame) —
   *  lets callers detect an edge-triggered press/release without tracking it
   *  themselves. */
  wasDown: boolean;
  lastPos: PointerPos;
  /** Cumulative drag offset in aspect-correct sketch coordinates. */
  dragOffset: { x: number; y: number };
  /**
   * True for a press that was already held at the last `reset()` (e.g. a finger
   * kept down while a new sketch loads). Such a press is ignored — excluded from
   * `isDown`/`wasDown`, fires no drag/click/up handlers — until it is released,
   * so it can't drive the freshly-loaded sketch. Cleared on release, and never
   * set for a press that *begins* after reset. */
  suppressed: boolean;
};

type DownHandler = (pos: PointerPos) => void;
type UpHandler = (pos: PointerPos) => void;
type ClickHandler = (pos: PointerPos) => void;
type DragHandler = (event: DragEvent) => void;

export class Input {
  private canvas: HTMLCanvasElement;

  private pointers: PointerData[] = [];

  /** Browser `pointerId` → slot in {@link pointers}, assigned in the order
   *  pointers first appear and freed when they lift.
   *
   *  The ids themselves cannot be used as slots: they are only guaranteed to be
   *  unique, and Chrome numbers the mouse 1 — so a plain mouse drove the
   *  second pointer and left `u_mouse` sitting at its 0.5, 0.5
   *  default forever. Kept across `reset()`, so a press held through one is
   *  still recognised as the same pointer when it is released. */
  private pointerSlots = new Map<number, number>();
  private touchPositions = new Map<number, PointerPos>();

  private downHandlers: DownHandler[] = [];
  private upHandlers: UpHandler[] = [];
  private clickHandlers: ClickHandler[] = [];
  private dragHandlers: DragHandler[] = [];
  private boundHandlers: Array<() => void> = [];
  scrollOffset = { x: 0, y: 0 };
  zoomTowardsMouse = { x: 0, y: 0, z: 1 };

  /** Tilt values in [-1, 1], from device orientation. */
  tiltX = 0;
  tiltY = 0;

  pointer(i: number): PointerData {
    // `pointerId` is browser-assigned and only guaranteed to be unique — not
    // small, not sequential, and not necessarily positive. iOS WebKit hands
    // out values for touches that fall outside 0..7, and the upper bound alone
    // let the negative ones index past the array and return undefined, which
    // then threw on the first property access in every pointer handler.
    if (!Number.isInteger(i) || i < 0 || i >= this.pointers.length) {
      return this.pointers[0];
    }
    return this.pointers[i];
  }

  /** True if any pointer is currently down (ignoring presses held across the
   *  last reset — see `PointerData.suppressed`). */
  get isDown(): boolean {
    return this.pointers.some((p) => p.isDown && !p.suppressed);
  }

  /** True if any pointer was down as of the last `update()` snapshot (ignoring
   *  presses held across the last reset). */
  get wasDown(): boolean {
    return this.pointers.some((p) => p.wasDown && !p.suppressed);
  }

  /** Snapshot `isDown` into `wasDown` for every pointer — call once per frame,
   *  after sketches have read `isDown`/`wasDown` for this frame, so next
   *  frame's `wasDown` reflects this one. */
  update(): void {
    for (const p of this.pointers) p.wasDown = p.isDown;
  }

  public readonly interaction: Interaction;

  constructor(canvas: HTMLCanvasElement) {
    this.interaction = createInteraction(canvas, KEY_CODES);
    this.canvas = canvas;
    this.reset();
    this.bind();
  }

  /** Register a click handler. Fires on pointer up if not dragging. */
  onClick(fn: ClickHandler): void {
    this.clickHandlers.push(fn);
  }

  onDown(fn: DownHandler): void {
    this.downHandlers.push(fn);
  }
  onUp(fn: UpHandler): void {
    this.upHandlers.push(fn);
  }

  /** Register a drag handler. Fires every move while pointer is down. */
  onDrag(fn: DragHandler): void {
    this.dragHandlers.push(fn);
  }

  reset(): void {
    this.interaction?.reset();
    const prev = this.pointers;
    this.scrollOffset = { x: 0, y: 0 };
    this.zoomTowardsMouse = { x: 0, y: 0, z: 1 };
    this.touchPositions.clear();
    this.pointers = [];
    for (let i = 0; i < 8; i++) {
      // Carry over whether this pointer is physically down. A press that spans
      // the reset (a finger held while the next sketch loads) stays down but is
      // marked `suppressed`, so it's ignored until released rather than
      // immediately driving the new sketch. A pointer that isn't down resets
      // clean, so a fresh press after reset registers normally.
      const heldAcrossReset = prev[i]?.isDown ?? false;
      this.pointers.push({
        pos: { x: 0.5, y: 0.5 },
        isDown: heldAcrossReset,
        wasDown: false,
        lastPos: { x: 0.5, y: 0.5 },
        dragOffset: { x: 0, y: 0 },
        suppressed: heldAcrossReset,
      });
    }
  }

  /** Remove all registered handlers (called between experiments). */
  clear(): void {
    this.downHandlers = [];
    this.upHandlers = [];
    this.clickHandlers = [];
    this.dragHandlers = [];
  }

  /** Remove DOM listeners entirely (called on full teardown). */
  destroy(): void {
    this.interaction.destroy();
    for (const handler of this.boundHandlers) {
      handler();
    }
    this.boundHandlers = [];
  }

  private initDeviceOrientation(): void {
    const handler = (event: DeviceOrientationEvent) => {
      if (event.beta !== null) {
        this.tiltX = Math.max(-1, Math.min(1, event.beta / 90));
      }
      if (event.gamma !== null) {
        this.tiltY = Math.max(-1, Math.min(1, event.gamma / 90));
      }
    };

    // Safari only exposes the device-orientation APIs in a secure context, so
    // over plain http (a phone hitting the dev server by LAN IP) the global is
    // undefined and a bare reference throws a ReferenceError, not a TypeError.
    // That used to escape the constructor and abort initApp partway, taking the
    // panels down with it — tilt is optional, so absence is just no tilt.
    if (typeof DeviceOrientationEvent === "undefined") return;

    const req = (
      DeviceOrientationEvent as unknown as {
        requestPermission: () => Promise<PermissionState>;
      }
    ).requestPermission;
    if (typeof req === "function") {
      // iOS 13+ requires user gesture. Defer to first pointer interaction.
      const onGesture = () => {
        req()
          .then((state: PermissionState) => {
            if (state === "granted") {
              window.addEventListener("deviceorientation", handler);
            }
          })
          .catch(() => {});
        this.canvas.removeEventListener("pointerdown", onGesture);
      };
      this.canvas.addEventListener("pointerdown", onGesture);
    } else {
      window.addEventListener("deviceorientation", handler);
    }

    this.boundHandlers.push(() =>
      window.removeEventListener("deviceorientation", handler),
    );
  }

  /** The slot this pointer owns, claiming the lowest free one the first time
   *  it is seen. More simultaneous pointers than slots fold onto the first,
   *  which is what {@link pointer} does with an out-of-range index anyway. */
  private slotFor(e: PointerEvent): number {
    const held = this.pointerSlots.get(e.pointerId);
    if (held !== undefined) return held;

    const taken = new Set(this.pointerSlots.values());
    for (let i = 0; i < this.pointers.length; i++) {
      if (taken.has(i)) continue;
      this.pointerSlots.set(e.pointerId, i);
      return i;
    }
    return 0;
  }

  getPointerData(e: PointerEvent) {
    return this.pointer(this.slotFor(e));
  }

  private bind(): void {
    const onDown = (event: PointerEvent) => {
      const pointer = this.getPointerData(event);

      pointer.isDown = true;
      // A press that begins now is a real, deliberate one — never suppressed,
      // even if this slot was carrying a suppressed press across a reset.
      pointer.suppressed = false;
      pointer.lastPos = this.normalize(event.clientX, event.clientY);
      pointer.pos = pointer.lastPos;
      if (event.pointerType === "touch") {
        this.touchPositions.set(event.pointerId, { x: event.clientX, y: event.clientY });
      }
      this.canvas.setPointerCapture(event.pointerId);

      const pos = this.normalize(event.clientX, event.clientY);
      for (const handler of this.downHandlers) {
        handler(pos);
      }
    };

    const onMove = (event: PointerEvent) => {
      const pos = this.normalize(event.clientX, event.clientY);
      const pointer = this.getPointerData(event);
      //
      if (pointer.isDown && !pointer.suppressed) {
        const dx = pos.x - pointer.lastPos.x;
        const dy = pos.y - pointer.lastPos.y;
        const coordinateScale = Math.max(1, Math.min(this.canvas.width, this.canvas.height));
        pointer.dragOffset.x += dx * this.canvas.width / coordinateScale;
        pointer.dragOffset.y += dy * this.canvas.height / coordinateScale;
        for (const handler of this.dragHandlers) {
          handler({ ...pos, dx, dy });
        }
        pointer.lastPos = pos;
      }
      if (event.pointerType === "touch" && pointer.isDown && !pointer.suppressed) {
        const previous = this.touchPositions.get(event.pointerId);
        if (previous) {
          this.accumulateScroll(previous.x - event.clientX, previous.y - event.clientY, event.clientX, event.clientY);
        }
        this.touchPositions.set(event.pointerId, { x: event.clientX, y: event.clientY });
      }
      pointer.pos = pos;
    };

    const onUp = (event: PointerEvent) => {
      const pos = this.normalize(event.clientX, event.clientY);
      const pointer = this.getPointerData(event);

      if (!pointer.isDown) {
        return;
      }

      // Release of a press that was held across a reset: consume it silently
      // (no click/up handlers) and clear the suppression so the next press on
      // this slot registers normally.
      if (pointer.suppressed) {
        pointer.isDown = false;
        pointer.suppressed = false;
        pointer.pos = pos;
        this.pointerSlots.delete(event.pointerId);
        if (this.canvas.hasPointerCapture(event.pointerId)) {
          this.canvas.releasePointerCapture(event.pointerId);
        }
        return;
      }

      const moved = Math.hypot(
        pos.x - pointer.lastPos.x,
        pos.y - pointer.lastPos.y,
      );
      if (moved < 0.01) {
        for (const handler of this.clickHandlers) {
          handler(pos);
        }
        for (const handler of this.upHandlers) {
          handler(pos);
        }
      }
      pointer.isDown = false;
      pointer.pos = pos;
      // Free the slot so the next finger down can take it. A mouse simply
      // claims the same one again on its next move, its id being stable.
      this.pointerSlots.delete(event.pointerId);
      this.touchPositions.delete(event.pointerId);
      if (this.canvas.hasPointerCapture(event.pointerId)) {
        this.canvas.releasePointerCapture(event.pointerId);
      }
    };

    const onCancel = (event: PointerEvent) => {
      const slot = this.pointerSlots.get(event.pointerId);
      if (slot === undefined) return;
      this.pointers[slot].isDown = false;
      this.pointers[slot].suppressed = false;
      this.pointerSlots.delete(event.pointerId);
      this.touchPositions.delete(event.pointerId);
    };
    const cancelPointers = () => {
      for (const pointer of this.pointers) pointer.isDown = false;
      this.pointerSlots.clear();
      this.touchPositions.clear();
    };
    const visibility = () => { if (document.hidden) cancelPointers(); };
    window.addEventListener("blur", cancelPointers);
    document.addEventListener("visibilitychange", visibility);
    this.boundHandlers.push(() => window.removeEventListener("blur", cancelPointers), () => document.removeEventListener("visibilitychange", visibility));
    this.canvas.addEventListener("pointerdown", onDown);
    this.canvas.addEventListener("pointermove", onMove);
    this.canvas.addEventListener("pointerup", onUp);
    this.canvas.addEventListener("pointercancel", onCancel);
    this.canvas.addEventListener("lostpointercapture", onCancel);

    const onWheel = (event: WheelEvent) => {
      const rect = this.canvas.getBoundingClientRect();
      const lineHeight = Number.parseFloat(getComputedStyle(this.canvas).lineHeight) || 16;
      const scale = event.deltaMode === WheelEvent.DOM_DELTA_LINE
        ? lineHeight
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
          ? Math.max(1, rect.height)
          : 1;
      this.accumulateScroll(event.deltaX * scale, event.deltaY * scale, event.clientX, event.clientY);
      event.preventDefault();
    };

    const onTouchMove = (event: TouchEvent) => event.preventDefault();
    this.canvas.addEventListener("wheel", onWheel, { passive: false });
    this.canvas.addEventListener("touchmove", onTouchMove, { passive: false });

    this.boundHandlers.push(
      () => this.canvas.removeEventListener("pointerdown", onDown),
      () => this.canvas.removeEventListener("pointermove", onMove),
      () => this.canvas.removeEventListener("pointerup", onUp),
      () => this.canvas.removeEventListener("pointercancel", onCancel),
      () => this.canvas.removeEventListener("lostpointercapture", onCancel),
      () => this.canvas.removeEventListener("wheel", onWheel),
      () => this.canvas.removeEventListener("touchmove", onTouchMove),
    );
  }

  private accumulateScroll(deltaX: number, deltaY: number, clientX: number, clientY: number): void {
    const oldScale = this.zoomTowardsMouse.z;
    this.scrollOffset.x += deltaX;
    this.scrollOffset.y += deltaY;
    const newScale = Math.exp(-this.scrollOffset.y * SCROLL_UNITS_PER_PIXEL);
    const cursor = this.normalize(clientX, clientY);
    const coordinateScale = Math.max(1, Math.min(this.canvas.width, this.canvas.height));
    const pointer = this.pointer(0);
    const cursorX = (cursor.x - 0.5) * this.canvas.width / coordinateScale;
    const cursorY = (cursor.y - 0.5) * this.canvas.height / coordinateScale;
    this.zoomTowardsMouse.x += (cursorX - pointer.dragOffset.x) * (oldScale - newScale);
    this.zoomTowardsMouse.y += (cursorY - pointer.dragOffset.y) * (oldScale - newScale);
    this.zoomTowardsMouse.z = newScale;
  }

  /**
   * Converts a DOM PointerEvent into 0..1 canvas-relative coordinates.
   * Y is flipped so origin is bottom-left, matching GLSL uv convention.
   */
  private normalize(clientX: number, clientY: number): PointerPos {
    const box = this.canvas.getBoundingClientRect();
    const aspect = this.canvas.width > 0 && this.canvas.height > 0
      ? this.canvas.width / this.canvas.height
      : box.width / Math.max(1, box.height);
    const boxAspect = box.width / Math.max(1, box.height);
    const width = boxAspect > aspect ? box.height * aspect : box.width;
    const height = boxAspect > aspect ? box.height : box.width / aspect;
    const left = box.left + (box.width - width) * 0.5;
    const top = box.top + (box.height - height) * 0.5;
    return {
      x: (clientX - left) / width,
      y: 1 - (clientY - top) / height,
    };
  }
}
