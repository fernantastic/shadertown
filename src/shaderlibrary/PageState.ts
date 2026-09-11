import {
  experiments,
  type ExperimentDefinition,
} from "./Registry";
import { Queue } from "./Queue";

export interface PageStateElements {
  previewEl: HTMLElement;
  loaderEl: HTMLElement;
  endEl: HTMLElement;
  sketchGuiEl: HTMLElement;
}

export type LaunchFn = (id: string, preview: boolean) => void;

export class PageState {
  private queue = new Queue<string>([
    "preview",
    "material",
    "lanscape",
    "marblesplats",
    "end",
  ]);
  private nonsketchStates = new Set(["preview", "loader", "end"]);
  // const SKETCH_NOT_IN_QUEUE = "_not_in_queue";

  private els!: PageStateElements;
  private launch!: LaunchFn;

  init(els: PageStateElements, launch: LaunchFn): void {
    this.els = els;
    this.launch = launch;
    this.renderEndList();
  }

  current(): string {
    return this.queue.current();
  }

  next(replace = false): void {
    this.apply(this.queue.next(), replace);
  }

  prev(replace = false): void {
    this.apply(this.queue.prev(), replace);
  }

  open(state: string, replace = false): void {
    this.apply(state, replace);
  }

  private setElementVisible(el: HTMLElement, visible: boolean): void {
    el?.classList.toggle("hidden", !visible);
  }

  private apply(state: string, replace = false): void {
    const isQueue = this.queue.getItems().includes(state);
    
    if (isQueue) {
      // if (!this.nonsketchStates.has(state)) {
      //   // Experiment not in the queue — rebuild for single-experiment mode.
      //   this.queue = new Queue<string>([state]);
      // }
      this.queue.setTo(state);
    }

    const isSketch = !isQueue || !this.nonsketchStates.has(state);

    // Visibility based on state.
    this.setElementVisible(this.els.previewEl, state === "preview");
    this.setElementVisible(this.els.loaderEl, state === "loader");
    this.setElementVisible(this.els.endEl, state === "end");
    this.setElementVisible(this.els.sketchGuiEl, isSketch);

    // Determine which sketch to show behind non-sketch pages.
    const sketchIds = this.queue
      .getItems()
      .filter((id) => !this.nonsketchStates.has(id));
    let backgroundId: string;
    if (isSketch) {
      backgroundId = state;
    } else if (state === "end") {
      backgroundId = sketchIds[sketchIds.length - 1];
    } else {
      // preview or loader: show the first sketch
      backgroundId = sketchIds[0];
    }
    this.launch(backgroundId, !isSketch);

    // Sync queue state to the URL so browser back/forward works.
    const url = new URL(window.location.href);
    if (isQueue)
      url.searchParams.set("queue", state);
    if (isSketch) {
      url.searchParams.set("exp", state);
    } else {
      url.searchParams.delete("exp");
    }
    if (replace) {
      history.replaceState({ queueState: state }, "", url.toString());
    } else {
      history.pushState({ queueState: state }, "", url.toString());
    }
  }

  /** Sketches in the order the queue defines, skipping the special states. */
  private getSketchesInQueueOrder(): ExperimentDefinition[] {
    return this.queue
      .getItems()
      .filter((id) => !this.nonsketchStates.has(id))
      .map((id) => experiments.find((d) => d.id === id))
      .filter((d): d is ExperimentDefinition => d !== undefined);
  }

  /** Render the thumbnail buttons on the end page, in queue order. */
  private renderEndList(): void {
    const listEl = document.getElementById("exp-list-end");
    if (!listEl) return;
    listEl.replaceChildren();

    for (const definition of this.getSketchesInQueueOrder()) {
      const btn = document.createElement("button");
      btn.className = "exp-btn";

      const thumbContainer = document.createElement("div");
      thumbContainer.className = "thumbnail-container";

      const img = document.createElement("img");
      img.className = "thumbnail";
      img.alt = "";
      // Never block the compositor decoding these — they're offscreen at
      // launch, and the browser only needs to show them once they scroll in.
      img.loading = "lazy";
      img.decoding = "async";
      img.src = `/thumbnails/${definition.id}.jpg`;

      thumbContainer.appendChild(img);
      btn.appendChild(thumbContainer);

      const title = document.createElement("span");
      title.className = "exp-btn-title";
      title.textContent = definition.name;
      btn.appendChild(title);

      btn.addEventListener("click", () => this.open(definition.id));
      listEl.appendChild(btn);
    }
  }
}
