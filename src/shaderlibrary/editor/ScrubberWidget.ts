/**
 * The popup you get when the caret lands on a number in the shader.
 *
 * What drives the shader while you drag is a *temporary* uniform. Opening the
 * popup compiles a derived copy of the source in which the literal has been
 * swapped for `u_scrub_preview` — declared `no-edit`, so it stays out of the
 * tweaks panel and out of the tweak group, and `Experiment.setUniform` falls
 * straight through to the canvas. Dragging therefore costs no recompile.
 *
 * The number in the editor follows the slider as you drag, so you can read the
 * value you are choosing off the code itself. Those edits are "quiet": they
 * mark the file dirty but deliberately skip the recompile, because the uniform
 * is already showing you the result. Closing recompiles from the buffer, which
 * is what retires the stand-in — by then the literal already holds the value.
 *
 * It reads the other way too: type the number and the popup follows *it*, and
 * the shader with it. That also costs no recompile, because the text being
 * typed is the very span the stand-in replaced, so the compiled shader does
 * not contain it (see previewCovers). While a preview is up the widget owns
 * the recompile for that reason — the ordinary path would compile the buffer
 * and retire the uniform mid-edit.
 *
 * Closing — ×, Escape, or moving the caret off — keeps whatever the value
 * ended up as. Escape dismisses the popup; it is not an undo.
 *
 * Two escapes from that flow:
 *
 *   → uniform  promotes for real — the literal becomes a declared uniform in
 *              your source and a control in the panel, keyframable and saved
 *              per variation.
 *   constants  `#define` bodies, array sizes and `const` initialisers are read
 *              before uniforms exist, so no stand-in is possible. Those rewrite
 *              the literal directly and recompile on a debounce.
 */

import type * as Monaco from "monaco-editor";
import type { UniformInfo } from "./CodePanel";
import { openColorPicker } from "../utils/colorPicker";
import {
  formatFloat,
  literalAt,
  previewSourceForLiteral,
  previewSourceForVector,
  promoteLiteral,
  promoteVector,
  PREVIEW_UNIFORM,
  renameUniform,
  literalText,
  vectorText,
  identifierAt,
  declarationOf,
  componentsOf,
  parseConstantInit,
  previewSourceForDeclared,
  previewSourceForOverride,
  writeDeclarationInit,
  type Identifier,
  type Declaration,
  type GlslType,
  setUniformRange,
  isScrubbableName,
  isBakeableUse,
  valueText,
  vectorAt,
  type NumericLiteral,
  type VectorLiteral,
} from "./scrubber";

export interface ScrubberEnv {
  monaco: typeof Monaco;
  editor: Monaco.editor.IStandaloneCodeEditor;
  /** Write a uniform. Falls through to the canvas for `no-edit` uniforms. */
  setUniform(name: string, values: number[]): void;
  /** The tweak group's own metadata for a uniform, if it has any. */
  uniformInfo(name: string): UniformInfo | null;
  /** The shader with #includes resolved, for looking up built-in types. */
  resolvedSource(): string;
  /** What a uniform was last set to on the canvas, built-ins included. */
  canvasUniform(name: string): readonly number[] | undefined;
  /** Compile this exact source without touching the editor buffer. */
  compileSource(source: string, signal: AbortSignal): Promise<boolean>;
  /** While true, buffer edits still mark the file dirty but do not recompile —
   *  the scrubber is only keeping the visible text in step with a uniform that
   *  is already driving the shader. */
  setQuiet(quiet: boolean): void;
  /** Recompile from the buffer as it stands. */
  recompile(): void;
  /** A collaborator's document update is still settling through Monaco. */
  remoteChangeActive(): boolean;
}

/** Recompile debounce while scrubbing a constant (preview mode needs none). */
const SCRUB_DELAY_MS = 80;

type Target =
  | { kind: "scalar"; literal: NumericLiteral }
  | { kind: "vector"; vector: VectorLiteral }
  /**
   * A variable name. How it is driven, and whether closing writes anything,
   * depends on what the name turns out to be:
   *
   *   group        a uniform the tweaks panel already owns — scrub it directly
   *                through the tweak group, exactly as its panel control does.
   *                Nothing is written; the value lives where it always did.
   *   declaration  a variable declared in this buffer. The stand-in initialises
   *                it while you drag, and closing writes the value onto the
   *                declaration — but only if what was there is a constant.
   *                A computed initialiser (`length(st - mouse)`) is code, so it
   *                previews and is then left exactly as it was.
   *   override     something with no declaration here — a built-in like
   *                u_resolution, or a uniform from an include. Every use is
   *                swapped for the stand-in so you can feel the value, and
   *                nothing is ever written back.
   */
  | {
      kind: "identifier";
      ident: Identifier;
      via: "group" | "declaration" | "override";
      decl: Declaration | null;
      type: GlslType;
      writes: boolean;
    };

export class ScrubberWidget {
  private readonly node: HTMLDivElement;
  private widget: Monaco.editor.IContentWidget | null = null;

  private target: Target | null = null;
  /** Live values, one per component. */
  private values: number[] = [];
  /** Values when the popup opened, so a no-op close writes nothing. */
  private original: number[] = [];
  /** Buffer contents when the popup opened — what a promotion is built from. */
  private baseSource = "";

  /**
   * preview  — a temporary uniform is driving the shader; the buffer is clean.
   * constant — the literal is being rewritten in place (compile-time values).
   * promoted — the value is now a real uniform in the source.
   */
  private mode: "preview" | "constant" | "promoted" | "identifier" = "preview";
  /** Name typed into the popup for a promotion; empty means auto-name. */
  private pendingName = "";
  private uniformName = "";
  private min = 0;
  private max = 1;
  private constantTimer: number | undefined;
  private constantDirty = false;
  private previewReady = false;
  private previewStarted = false;
  private previewRequest = new AbortController();
  private previewFrame: number | null = null;
  private previewTimer: number | undefined;
  private settleTimer: number | undefined;
  private settleGeneration = 0;
  private settleDirty = false;
  private dragging = false;
  private releaseDrag = () => {
    if (!this.dragging) return;
    this.dragging = false;
    this.scheduleSettle();
  };
  private previewGeneration = 0;
  /**
   * Set while this widget is the one writing to the buffer, so the
   * content-change hook can tell your typing from the popup's own edits.
   * Read synchronously during the change, before the deferred handler runs.
   */
  private writing = false;
  /**
   * Set by {@link bake}: the name has just been replaced by its value, so
   * closing must not also write through the old target.
   */
  private baked = false;
  /**
   * The literal's span in {@link baseSource} — i.e. in the source the preview
   * was actually compiled from, which is what the stand-in uniform replaced.
   * Null outside preview mode.
   */
  private previewSpan: { line: number; startCol: number; endCol: number } | null =
    null;
  /** Offset of the target in the pre-edit model. Remote Monaco deltas move it
   * without adding a decoration (which would recurse through y-monaco's own
   * awareness decorations). */
  private anchorOffset: number | null = null;

  constructor(private readonly env: ScrubberEnv) {
    this.node = document.createElement("div");
    this.node.className = "code-scrubber";
    window.addEventListener("pointerup", this.releaseDrag, true);
    window.addEventListener("pointercancel", this.releaseDrag, true);
    // Clicks inside the popup must not bubble back into the editor, or
    // focusing the name field would re-run detection and close the popup.
    this.node.addEventListener("mousedown", (e) => e.stopPropagation());
    // Escape while a field inside the popup has focus never reaches the
    // editor, so the popup handles it too.
    this.node.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      this.cancel();
      this.env.editor.focus();
    });
  }

  /** True while the popup is on screen. */
  isOpen(): boolean {
    return this.target !== null;
  }

  /**
   * Every write this widget makes to the buffer goes through here, flagged as
   * its own so {@link onBufferChanged} does not mistake it for you typing and
   * re-read the literal the widget is halfway through rewriting.
   */
  private applyEdits(
    source: string,
    edits: Monaco.editor.IIdentifiedSingleEditOperation[],
  ): void {
    this.writing = true;
    try {
      this.env.editor.executeEdits(source, edits);
    } finally {
      this.writing = false;
    }
  }

  /** The caret moved: open on a number, close otherwise. */
  onCaret(position: Monaco.Position): void {
    if (this.target && this.env.remoteChangeActive()) return;
    const model = this.env.editor.getModel();
    if (!model) return this.hide();

    const lineText = model.getLineContent(position.lineNumber);

    // A caret inside vec3(0.1, 0.2, 0.3) sits on a literal *and* in a
    // constructor; the constructor is the more useful thing to edit.
    const vec = vectorAt(lineText, position.lineNumber, position.column);
    if (vec) {
      if (this.isSameTarget("vector", vec.line, vec.startCol)) return;
      this.hide();
      return this.open({ kind: "vector", vector: vec });
    }

    const lit = literalAt(lineText, position.lineNumber, position.column);
    if (lit) {
      if (this.isSameTarget("scalar", lit.line, lit.startCol)) return;
      this.hide();
      return this.open({ kind: "scalar", literal: lit });
    }

    // Not a number — try the identifier under the caret.
    const ident = identifierAt(lineText, position.lineNumber, position.column);
    if (!ident) return this.hide();
    if (this.isSameTarget("identifier", ident.line, ident.startCol)) return;
    this.hide();
    this.openIdentifier(ident);
  }

  /**
   * Escape: put the popup away and keep the value.
   *
   * Dismissing the popup, not undoing the edit. A number you dragged to is a
   * number you chose — Escape only says you have finished adjusting it, and a
   * value you never touched is left exactly as it was written. So this is
   * simply {@link hide}, which is also what × does.
   *
   * The caret does not move when the popup closes, so nothing reopens it; the
   * next open comes from the caret moving somewhere, including back onto this
   * same number.
   */
  cancel(): void {
    this.hide();
  }

  /**
   * The buffer changed while the popup was open.
   *
   * Deferred: the caret settles after the model does, so reading it now would
   * see where it was before the keystroke. The `writing` check has to happen
   * here though — synchronously, while the flag is still set — because by the
   * time the deferred call runs the widget's own edit has finished.
   *
   * Returns whether the widget is taking over the recompile for this edit. In
   * preview mode it must: the ordinary path compiles the *buffer*, and that is
   * the source with no stand-in uniform in it. Letting it run would retire the
   * uniform the popup is still driving, and the slider would go dead the moment
   * you typed a digit. {@link onEdit} decides what the shader actually needs —
   * usually nothing at all.
   */
  onBufferChanged(
    event?: Monaco.editor.IModelContentChangedEvent,
    remote = false,
  ): boolean {
    if (!this.target || this.writing) return false;
    const owns = this.mode === "preview" && this.target.kind !== "identifier";
    if (remote && owns && event) {
      // A remote edit elsewhere in the shader should update the running
      // program, but it is not a request to dismiss this browser's popup.
      // Rebase the preview on the new shared source. If the edited range
      // touched the number itself, retain the conservative old behaviour.
      if (!this.moveAnchorThroughRemoteEdit(event)) {
        this.hide();
      } else {
        // Monaco can expose a transient intermediate token while a remote
        // multi-character insertion is arriving as several deltas. Failure to
        // parse that momentary model is not a conflict: retain the last valid
        // preview and let the next delta retry the rebase.
        this.rebasePreview();
      }
      return true;
    }
    window.setTimeout(() => this.onEdit(), 0);
    return owns;
  }

  private targetLength(): number | null {
    const t = this.target;
    if (!t || t.kind === "identifier") return null;
    const span = t.kind === "scalar" ? t.literal : t.vector;
    return span.endCol - span.startCol;
  }

  private moveAnchorThroughRemoteEdit(
    event: Monaco.editor.IModelContentChangedEvent,
  ): boolean {
    const anchor = this.anchorOffset;
    const length = this.targetLength();
    if (anchor === null || length === null) return false;
    const end = anchor + length;
    let shift = 0;
    for (const change of event.changes) {
      const changeStart = change.rangeOffset;
      const changeEnd = changeStart + change.rangeLength;
      const touches = change.rangeLength === 0
        ? changeStart >= anchor && changeStart <= end
        : changeStart < end && changeEnd > anchor;
      if (touches) return false;
      if (changeEnd <= anchor) shift += change.text.length - change.rangeLength;
    }
    this.anchorOffset = anchor + shift;
    return true;
  }

  /** Re-read the tracked token and compile the local preview over the newest
   * collaborative source. Nothing from the transformed source is written to
   * Monaco or Yjs. */
  private rebasePreview(): boolean {
    const model = this.env.editor.getModel();
    const t = this.target;
    if (!model || !t || t.kind === "identifier" || this.anchorOffset === null) return false;

    const position = model.getPositionAt(this.anchorOffset);
    const line = position.lineNumber;
    const column = position.column;
    const lineText = model.getLineContent(line);
    if (t.kind === "scalar") {
      const literal = literalAt(lineText, line, column);
      if (!literal || literal.startCol !== column) return false;
      t.literal = literal;
      this.values = [literal.value];
    } else {
      const vector = vectorAt(lineText, line, column);
      if (!vector || vector.startCol !== column) return false;
      t.vector = vector;
      this.values = vector.values.slice();
    }

    this.baseSource = model.getValue();
    const span = t.kind === "scalar" ? t.literal : t.vector;
    this.previewSpan = {
      line: span.line,
      startCol: span.startCol,
      endCol: span.endCol,
    };
    // A collaborator may temporarily leave the shared shader invalid while
    // typing. Keep the popup and the last successfully compiled preview alive
    // in that case; a later remote edit will try this rebase again.
    if (this.previewStarted) this.startPreview(this.compilePreview(this.previewSource()), true);
    else this.env.recompile();
    this.render();
    this.show(span.line, span.startCol);
    return true;
  }

  /**
   * Whether the compiled preview still matches the buffer.
   *
   * True when the two differ only inside the literal's own span — the span the
   * stand-in uniform replaced, so its text is not in the compiled shader at
   * all. That is the ordinary case of typing a number, and it means the shader
   * needs no recompile: writing the uniform is enough.
   *
   * The check is explicit rather than assumed because an edit does not have to
   * be a keystroke. Undo, redo and paste can rewrite lines far from the caret
   * and still leave it sitting on a number at the same column.
   */
  private previewCovers(buffer: string, span: {
    line: number;
    startCol: number;
    endCol: number;
  }): boolean {
    const p = this.previewSpan;
    if (!p || p.line !== span.line) return false;

    const a = this.baseSource.split("\n");
    const b = buffer.split("\n");
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (i !== p.line - 1 && a[i] !== b[i]) return false;
    }

    const la = a[p.line - 1] ?? "";
    const lb = b[span.line - 1] ?? "";
    return (
      p.startCol === span.startCol &&
      la.slice(0, p.startCol - 1) === lb.slice(0, span.startCol - 1) &&
      la.slice(p.endCol - 1) === lb.slice(span.endCol - 1)
    );
  }

  /**
   * Track a number being typed rather than dragged.
   *
   * The caret is already on the literal, so editing it in the buffer is the
   * other way to set the same value — the popup should follow it, and the
   * shader with it. In preview mode that costs nothing: the stand-in uniform
   * is already in the compiled shader, so the typed value is just written to
   * it, exactly as a slider movement would be.
   *
   * The literal has to stay put for that to hold, because the compiled preview
   * pinned this one position when it substituted the stand-in. If it moved, or
   * stopped being a number, the popup closes instead of driving the wrong
   * thing — and the caret watcher reopens it, freshly compiled, a moment later.
   */
  private onEdit(): void {
    const t = this.target;
    if (!t || this.writing) return;
    // A promotion rewrote the source deliberately; an identifier's value does
    // not live in the text at all. Neither is a number being typed.
    if (this.mode === "promoted" || t.kind === "identifier") return this.hide();

    const model = this.env.editor.getModel();
    const pos = this.env.editor.getPosition();
    if (!model || !pos) return this.hide();
    const lineText = model.getLineContent(pos.lineNumber);

    if (t.kind === "vector") {
      const vec = vectorAt(lineText, pos.lineNumber, pos.column);
      if (!vec || vec.line !== t.vector.line || vec.startCol !== t.vector.startCol) {
        return this.hide();
      }
      t.vector = vec;
      this.values = vec.values.slice();
    } else {
      const lit = literalAt(lineText, pos.lineNumber, pos.column);
      if (!lit || lit.line !== t.literal.line || lit.startCol !== t.literal.startCol) {
        return this.hide();
      }
      t.literal = lit;
      this.values = [lit.value];
    }

    // A typed number outside the range grows it, the same way the popup's own
    // value field does — otherwise the slider just pins to one end.
    for (const v of this.values) {
      if (v < this.min) this.min = v;
      if (v > this.max) this.max = v;
    }

    if (this.mode === "preview") {
      const span = t.kind === "vector" ? t.vector : t.literal;
      if (!this.previewCovers(model.getValue(), span)) {
        // Something outside the stand-in's span moved, so the compiled preview
        // is not this buffer any more. Close: hide() recompiles from the
        // buffer, which is what the edit needed anyway, and the caret watcher
        // reopens on a fresh preview once the typing settles.
        return this.hide();
      }
      // The shader takes the typed number the same way it takes a drag: the
      // stand-in is already compiled in, so this is the whole update.
      if (this.previewStarted && this.previewReady) this.env.setUniform(this.uniformName, this.values);
      this.settleDirty = true;
      this.scheduleSettle();
    }
    this.render();
  }

  /** Work out what a name is, and drive it in whichever way fits. */
  private openIdentifier(ident: Identifier): void {
    this.cancelSettle();
    this.settleDirty = false;
    const model = this.env.editor.getModel();
    if (!model) return;
    const source = model.getValue();
    const info = this.env.uniformInfo(ident.name);
    if (!info) return;

    // Anything the scrubber cannot stand in for — a sampler, a matrix, a
    // struct — is left alone. Without this a sampler falls through to the
    // override path, which renames its declaration and adds a float of the
    // same name: a shader that no longer compiles, from a click on a word.
    if (!isScrubbableName(source, ident.name)) return;
    const decl = declarationOf(source, ident.name);

    // A uniform the panel already owns: scrub it where it lives.
    if (info) {
      this.beginIdentifier(source, {
        kind: "identifier",
        ident,
        via: "group",
        decl: null,
        type: (["float", "vec2", "vec3", "vec4"][info.components - 1] ??
          "float") as GlslType,
        writes: false,
      }, info.values, info.min, info.max);
      return;
    }

    // A uniform declared here but not annotated: still a uniform, so drive it
    // straight rather than standing in for it.
    if (decl?.kind === "uniform") {
      const seed =
        parseConstantInit(decl.init) ?? new Array(componentsOf(decl.type)).fill(0);
      this.beginIdentifier(source, {
        kind: "identifier", ident, via: "group", decl, type: decl.type, writes: false,
      }, seed, 0, 1);
      this.uniformName = ident.name;
      return;
    }

    if (decl?.kind === "local") {
      const seed =
        parseConstantInit(decl.init) ??
        new Array(componentsOf(decl.type)).fill(0);
      const target: Target = {
        kind: "identifier", ident, via: "declaration", decl, type: decl.type,
        // Only overwrite what was already a constant. Replacing a computation
        // with a number would silently delete the code that produced it.
        writes: decl.initIsConstant,
      };
      this.beginIdentifier(source, target, seed, 0, 1);
      return;
    }

    // No declaration in this buffer, so look in the include-resolved source:
    // that is where built-ins like u_resolution are declared, and their type
    // matters — overriding a vec2 with a float turns `u_resolution.x` into a
    // compile error rather than a preview.
    const resolved = declarationOf(this.env.resolvedSource(), ident.name);
    const type: GlslType = resolved?.type ?? "float";
    const n = componentsOf(type);

    // Seed from the value the canvas is actually driving. Built-ins are set
    // every frame from the renderer — u_resolution is around 1280x720, not
    // the 1 a blind default would guess — so reading the live value is the
    // difference between a slider that starts where the shader is and one
    // that jumps it somewhere meaningless the moment it opens.
    const live = this.env.canvasUniform(ident.name);
    const seed =
      live && live.length ? live.slice(0, n) : new Array(n).fill(1);
    while (seed.length < n) seed.push(seed[0] ?? 1);

    const spread = Math.max(...seed.map((v) => Math.abs(v)), 1);
    const max = Math.round(spread * 2 * 1e6) / 1e6;
    const min = seed.some((v) => v < 0) ? -max : 0;

    this.beginIdentifier(source, {
      kind: "identifier", ident, via: "override", decl: null, type, writes: false,
    }, seed, min, max);
  }

  private beginIdentifier(
    source: string,
    target: Target & { kind: "identifier" },
    seed: number[],
    min: number,
    max: number,
  ): void {
    this.target = target;
    this.baseSource = source;
    this.values = seed.slice();
    this.original = seed.slice();
    this.min = min;
    this.max = max;
    this.mode = "identifier";
    this.uniformName =
      target.via === "group" ? target.ident.name : PREVIEW_UNIFORM;
    this.previewReady = target.via === "group";

    this.render();
    this.show(target.ident.line, target.ident.startCol);
    if (target.via !== "group") this.schedulePreview(target, () => {
      if (target.via === "declaration" && target.decl) {
        this.startPreview(this.compilePreview(
          previewSourceForDeclared(source, target.decl, min, max, seed),
        ));
      } else if (target.via === "override") {
        this.startPreview(this.compilePreview(
          previewSourceForOverride(source, target.ident.name, target.type, min, max, seed),
        ));
      }
    });
  }

  private schedulePreview(target: Target, prepare: () => void): void {
    if (this.previewFrame !== null) cancelAnimationFrame(this.previewFrame);
    window.clearTimeout(this.previewTimer);
    const generation = this.previewGeneration;
    this.previewFrame = requestAnimationFrame(() => {
      this.previewFrame = requestAnimationFrame(() => {
        this.previewFrame = null;
        this.previewTimer = window.setTimeout(() => {
          this.previewTimer = undefined;
          if (this.target === target && this.previewGeneration === generation) prepare();
        }, SCRUB_DELAY_MS);
      });
    });
  }

  cancelPendingPreview(): void {
    this.previewRequest.abort();
  }

  private compilePreview(source: string): Promise<boolean> {
    this.cancelPendingPreview();
    this.previewRequest = new AbortController();
    return this.env.compileSource(source, this.previewRequest.signal);
  }

  private startPreview(
    compilation: Promise<boolean>,
    preserveOnFailure = false,
  ): void {
    this.previewStarted = true;
    const generation = ++this.previewGeneration;
    const wasReady = this.previewReady;
    if (!preserveOnFailure) this.previewReady = false;
    void compilation.then(
      (ready) => {
        if (generation !== this.previewGeneration || !this.target) return;
        if (!ready) {
          if (preserveOnFailure) {
            this.previewReady = wasReady;
            this.render();
            return;
          }
          if (this.mode !== "preview" || this.target.kind === "identifier") this.hide();
          return;
        }
        this.previewReady = true;
        this.env.setUniform(this.uniformName, this.values);
        if (this.mode !== "preview" || this.target.kind === "identifier") this.render();
      },
      () => {
        if (generation !== this.previewGeneration || !this.target) return;
        if (preserveOnFailure) {
          this.previewReady = wasReady;
          this.render();
        } else if (this.mode !== "preview" || this.target.kind === "identifier") {
          this.hide();
        }
      },
    );
  }

  private isSameTarget(kind: string, line: number, startCol: number): boolean {
    if (!this.target || this.target.kind !== kind) return false;
    const t =
      this.target.kind === "scalar"
        ? this.target.literal
        : this.target.kind === "vector"
          ? this.target.vector
          : this.target.ident;
    return t.line === line && t.startCol === startCol;
  }

  private open(target: Target): void {
    this.cancelSettle();
    this.settleDirty = false;
    const model = this.env.editor.getModel();
    if (!model) return;

    this.target = target;
    this.previewStarted = false;
    this.baseSource = model.getValue();
    this.uniformName = PREVIEW_UNIFORM;

    // open() handles literals and vectors; identifiers arrive through
    // openIdentifier(), which decides how to drive them first.
    if (target.kind === "identifier") return;

    const promotable =
      target.kind === "scalar"
        ? target.literal.promotable
        : target.vector.promotable;
    this.values =
      target.kind === "scalar"
        ? [target.literal.value]
        : target.vector.values.slice();
    this.original = this.values.slice();

    const spread = Math.max(...this.values.map((v) => Math.abs(v)));
    this.max =
      spread === 0 ? 1 : spread <= 1 ? 1 : Math.round(spread * 2e6) / 1e6;
    this.min = this.values.some((v) => v < 0) ? -this.max : 0;

    if (promotable) {
      this.mode = "preview";
      this.previewReady = false;
      const a = target.kind === "scalar" ? target.literal : target.vector;
      this.previewSpan = { line: a.line, startCol: a.startCol, endCol: a.endCol };
    } else {
      this.mode = "constant";
      this.previewReady = true;
    }

    this.render();
    const anchor = target.kind === "scalar" ? target.literal : target.vector;
    this.anchorOffset = model.getOffsetAt({
      lineNumber: anchor.line,
      column: anchor.startCol,
    });
    this.show(anchor.line, anchor.startCol);
    if (promotable) this.schedulePreview(target, () => this.beginLiteralPreview());
  }

  private beginLiteralPreview(): void {
    if (this.previewStarted || !this.target || this.target.kind === "identifier") return;
    const model = this.env.editor.getModel();
    if (!model) return;
    this.baseSource = model.getValue();
    const span = this.target.kind === "scalar" ? this.target.literal : this.target.vector;
    this.previewSpan = { line: span.line, startCol: span.startCol, endCol: span.endCol };
    this.startPreview(this.compilePreview(this.previewSource()));
  }

  private cancelSettle(): void {
    window.clearTimeout(this.settleTimer);
    this.settleTimer = undefined;
    this.settleGeneration++;
  }

  private scheduleSettle(): void {
    if (this.mode !== "preview" || !this.settleDirty || this.dragging) return;
    const model = this.env.editor.getModel();
    const target = this.target;
    if (!model || !target || target.kind === "identifier") return;
    this.cancelSettle();
    const generation = this.settleGeneration;
    const version = model.getVersionId();
    const source = model.getValue();
    const span = target.kind === "scalar" ? target.literal : target.vector;
    const preview = target.kind === "scalar"
      ? previewSourceForLiteral(source, target.literal, this.min, this.max)
      : previewSourceForVector(source, target.vector, this.min, this.max);
    const values = this.values.slice();
    const uniform = this.uniformName;
    this.settleTimer = window.setTimeout(() => {
      this.settleTimer = undefined;
      if (generation !== this.settleGeneration || model.isDisposed() || this.env.editor.getModel() !== model || model.getVersionId() !== version) return;
      this.settleDirty = false;
      void this.compilePreview(preview).then((ready) => {
        if (generation !== this.settleGeneration || model.isDisposed() || this.env.editor.getModel() !== model || model.getVersionId() !== version) return;
        if (!ready) {
          if (this.target === target) this.settleDirty = true;
          return;
        }
        this.env.setUniform(uniform, values);
        if (this.target === target && this.mode === "preview") {
          this.previewStarted = true;
          this.previewReady = true;
          this.baseSource = source;
          this.previewSpan = { line: span.line, startCol: span.startCol, endCol: span.endCol };
        }
      }).catch(() => {
        if (generation === this.settleGeneration && this.target === target) this.settleDirty = true;
      });
    }, SCRUB_DELAY_MS);
  }

  private previewSource(): string {
    const t = this.target!;
    if (t.kind === "scalar") {
      return previewSourceForLiteral(this.baseSource, t.literal, this.min, this.max);
    }
    if (t.kind === "vector") {
      return previewSourceForVector(this.baseSource, t.vector, this.min, this.max);
    }
    return this.baseSource;
  }

  /** Apply a slider movement. */
  private onValue(index: number, v: number): void {
    if (this.values[index] === v) return;
    this.values[index] = v;

    if (this.mode === "constant") return this.scrubConstant();

    // The uniform is what the shader actually reads, so it goes first. For an
    // identifier this is either the panel's own uniform or the stand-in;
    // either way the write is identical from here.
    if (this.previewReady) this.env.setUniform(this.uniformName, this.values);
    if (this.mode === "identifier") return;

    // In preview mode the number on screen should follow the slider, so the
    // literal is rewritten as you drag. It is a quiet edit: the shader is
    // already being driven by the uniform, so recompiling here would only
    // throw away the preview and stutter the drag.
    if (this.mode === "preview") {
      this.cancelSettle();
      this.writeLiteral(true);
      this.settleDirty = true;
      if (!this.dragging) this.scheduleSettle();
    }
  }

  /**
   * Write the current values into the literal in the buffer.
   * `quiet` suppresses the recompile that a normal edit would trigger.
   */
  private writeLiteral(quiet: boolean): void {
    const model = this.env.editor.getModel();
    const t = this.target;
    if (!model || !t) return;

    if (t.kind === "identifier") return; // identifiers write via their declaration
    const target = t.kind === "scalar" ? t.literal : t.vector;
    const text =
      t.kind === "scalar"
        ? literalText(t.literal, this.values[0])
        : vectorText(t.vector, this.values);

    // A ranged edit, not a whole-file replace: replacing everything moves the
    // caret to the end, which trips the caret watcher and shuts the popup
    // halfway through a drag.
    const range = new this.env.monaco.Range(
      target.line,
      target.startCol,
      target.line,
      target.endCol,
    );

    if (quiet) this.env.setQuiet(true);
    this.applyEdits("scrubber.live", [
      { range, text, forceMoveMarkers: true },
    ]);
    if (quiet) this.env.setQuiet(false);

    // The replacement changes length as you drag, so the end column has to
    // follow or the next edit clips the wrong characters.
    if (t.kind === "scalar") {
      t.literal = {
        ...t.literal,
        text,
        value: this.values[0],
        endCol: t.literal.startCol + text.length,
      };
    } else {
      t.vector = {
        ...t.vector,
        values: this.values.slice(),
        endCol: t.vector.startCol + text.length,
      };
    }
  }

  /** Compile-time constants: rewrite the text and recompile on a debounce. */
  private scrubConstant(): void {
    this.writeLiteral(true);
    this.constantDirty = true;
    window.clearTimeout(this.constantTimer);
    this.constantTimer = window.setTimeout(
      () => {
        this.constantDirty = false;
        this.env.recompile();
      },
      SCRUB_DELAY_MS,
    );
  }

  private flushConstant(): void {
    if (!this.constantDirty) return;
    window.clearTimeout(this.constantTimer);
    this.constantDirty = false;
    this.env.recompile();
  }

  /**
   * Close out a preview: recompile from the buffer, which retires the stand-in
   * uniform. The literal already holds the scrubbed value — it was kept in
   * step throughout the drag — so there is nothing left to write.
   */
  private commit(): void {
    if (this.mode === "identifier") return this.commitIdentifier();
    if (this.mode === "constant") {
      this.flushConstant();
      return;
    }
    if (this.mode !== "preview") return;
    const model = this.env.editor.getModel();
    const target = this.target;
    if (model && target && target.kind !== "identifier") {
      const span = target.kind === "scalar" ? target.literal : target.vector;
      if (!this.previewCovers(model.getValue(), span) ||
          !this.previewReady && this.values.some((value, index) => value !== this.original[index])) this.env.recompile();
    }
  }

  private commitIdentifier(): void {
    const t = this.target;
    if (!t || t.kind !== "identifier") return;

    // A panel uniform keeps its value in the tweak group, exactly as if you had
    // dragged its control — nothing to write, nothing to undo.
    if (t.via === "group") return;

    const model = this.env.editor.getModel();
    if (t.via === "declaration" && t.writes && t.decl && model) {
      const changed = this.values.some((v, i) => v !== this.original[i]);
      if (changed) {
        const next = writeDeclarationInit(model.getValue(), t.decl, this.values);
        this.applyEdits("scrubber.declare", [
          { range: model.getFullModelRange(), text: next.source },
        ]);
        // The edit itself triggers the panel's recompile.
        return;
      }
    }

    // Override, or a computed initialiser we refuse to overwrite: the stand-in
    // simply retires and the shader goes back to what the buffer says.
    this.env.recompile();
  }

  /** Promote for real: the literal becomes a uniform in the source. */
  private promote(): void {
    const model = this.env.editor.getModel();
    const t = this.target;
    if (!model || !t) return;

    // From the live buffer: the literal has been rewritten in place during the
    // drag, so the opening snapshot's coordinates no longer line up.
    const source = model.getValue();
    const chosen = this.pendingName || undefined;
    const result =
      t.kind === "scalar"
        ? promoteLiteral(source, { ...t.literal, value: this.values[0] }, chosen)
        : t.kind === "vector"
          ? promoteVector(source, { ...t.vector, values: this.values.slice() }, chosen)
          : null;
    if (!result) return;

    this.previewGeneration++;
    this.applyEdits("scrubber.promote", [
      { range: model.getFullModelRange(), text: result.source },
    ]);

    this.mode = "promoted";
    this.uniformName = result.name;
    this.min = result.min;
    this.max = result.max;

    // The declaration added a line, so the anchor moved down one.
    if (t.kind === "scalar") {
      t.literal = { ...t.literal, line: t.literal.line + 1 };
    } else if (t.kind === "vector") {
      t.vector = { ...t.vector, line: t.vector.line + 1 };
    }

    this.env.recompile();
    this.render();
    const anchor =
      t.kind === "scalar" ? t.literal : t.kind === "vector" ? t.vector : t.ident;
    this.show(anchor.line, anchor.startCol);
  }

  /**
   * Promotion the other way round: replace this use of the name with the value
   * it is currently holding, so `u_col_1` becomes `vec3(0.865, 0.192, 0.192)`.
   *
   * Only this one occurrence, and the declaration stays where it is. A uniform
   * is usually read in several places and this is a statement about the place
   * you are looking at; sweeping the rest — and deleting a declaration that may
   * still be in use — is not something a small button should decide. If it does
   * end up unused, the panel drops the control on the next compile and the line
   * is yours to delete.
   *
   * The value written is what the popup is showing, not what the canvas last
   * received: for an override the canvas still holds the real built-in while
   * the stand-in carries the number you dragged to.
   */
  private bake(): void {
    const model = this.env.editor.getModel();
    const t = this.target;
    if (!model || !t || t.kind !== "identifier") return;

    const range = new this.env.monaco.Range(
      t.ident.line,
      t.ident.startCol,
      t.ident.line,
      t.ident.endCol,
    );

    // This edit is a real one: it recompiles through the panel's usual path,
    // which is also what retires any stand-in uniform. So closing afterwards
    // must write nothing more — hence the flag.
    this.baked = true;
    this.applyEdits("scrubber.bake", [
      { range, text: valueText(t.type, this.values) },
    ]);
    this.hide();
  }

  private rename(to: string): void {
    const model = this.env.editor.getModel();
    if (!model || !to || to === this.uniformName) return;
    if (!/^[A-Za-z_]\w*$/.test(to)) return;
    this.applyEdits("scrubber.rename", [
      {
        range: model.getFullModelRange(),
        text: renameUniform(model.getValue(), this.uniformName, to),
      },
    ]);
    this.uniformName = to;
    this.env.recompile();
  }

  private persistRange(): void {
    if (this.mode !== "promoted") return;
    const model = this.env.editor.getModel();
    if (!model) return;
    const next = setUniformRange(
      model.getValue(),
      this.uniformName,
      this.min,
      this.max,
    );
    if (next === model.getValue()) return;
    this.applyEdits("scrubber.range", [
      { range: model.getFullModelRange(), text: next },
    ]);
    this.env.recompile();
  }

  // UI

  private render(): void {
    const t = this.target;
    if (!t) return;
    this.node.replaceChildren();

    const head = document.createElement("div");
    head.className = "code-scrubber-row";

    if (this.mode === "promoted") {
      const name = document.createElement("input");
      name.className = "code-scrubber-name";
      name.value = this.uniformName;
      name.title = "Rename this uniform everywhere it appears";
      name.addEventListener("change", () => this.rename(name.value.trim()));
      head.appendChild(name);
    } else if (this.mode === "constant") {
      const tag = document.createElement("span");
      tag.className = "code-scrubber-tag";
      tag.textContent = "";
      tag.title =
        "Read before uniforms exist (preprocessor, array size or const), so " +
        "this rewrites the source and recompiles as you drag.";
      head.appendChild(tag);
    } else if (this.mode === "identifier" && t.kind === "identifier") {
      const tag = document.createElement("span");
      tag.className = "code-scrubber-tag";
      tag.textContent = t.ident.name;
      tag.title =
        t.via === "group"
          ? "A uniform the tweaks panel owns — this scrubs it where it lives, " +
            "so the panel control moves with you and the value is saved as usual."
          : t.via === "declaration"
            ? t.writes
              ? "Driving this variable from a temporary uniform. Closing writes " +
                "the value onto its declaration."
              : "Driving this variable from a temporary uniform. Its declaration " +
                "computes a value, so closing leaves the code untouched."
            : "No declaration here (a built-in, or a uniform from an include). " +
              "Every use is overridden while you drag; nothing is written back.";
      head.appendChild(tag);

      if (t.via !== "group") {
        const note = document.createElement("span");
        note.className = "code-scrubber-note";
        note.textContent = t.writes ? "writes on close" : "preview only";
        head.appendChild(note);
      }

      // Only where a value can stand in for the name: a declaration or a
      // parameter is the same word, and substituting there breaks the shader.
      const line = this.env.editor.getModel()?.getLineContent(t.ident.line);
      if (line && isBakeableUse(line, t.ident)) {
        const bake = document.createElement("button");
        bake.className = "code-scrubber-promote code-scrubber-bake";
        bake.textContent = "bake";
        bake.title =
          `Replace this ${t.ident.name} with the value it is holding ` +
          `(${valueText(t.type, this.values)}). The opposite of promoting: ` +
          "this use stops following the uniform. Only here — the declaration " +
          "and any other uses are left alone.";
        bake.addEventListener("click", () => this.bake());
        head.appendChild(bake);
      }
    } else {
      const tag = document.createElement("span");
      tag.className = "code-scrubber-tag";
      tag.textContent = t.kind === "vector" ? t.vector.ctor : "";
      tag.title =
        "Driving a temporary uniform — closing writes the value back into the " +
        "number you started from.";
      head.appendChild(tag);

      // Name the uniform up front, or leave it blank to have one generated.
      const nameField = document.createElement("input");
      nameField.className = "code-scrubber-newname";
      nameField.placeholder = "name";
      nameField.value = this.pendingName;
      nameField.title =
        "Name for the uniform if you promote this. Leave empty to auto-name.";
      nameField.addEventListener("input", () => {
        this.pendingName = nameField.value.trim();
      });
      // Enter promotes: typing a name is already saying you want to keep it,
      // so reaching for the button afterwards is a step for nothing.
      nameField.addEventListener("keydown", (e) => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        e.stopPropagation();
        this.pendingName = nameField.value.trim();
        this.promote();
      });
      head.appendChild(nameField);

      const promote = document.createElement("button");
      promote.className = "code-scrubber-promote";
      promote.textContent = "→ uniform";
      promote.title =
        "Keep this as a real uniform in the shader, so it becomes a control " +
        "in the tweaks panel — keyframable and saved per variation.";
      promote.addEventListener("click", () => this.promote());
      head.appendChild(promote);
    }

    const close = document.createElement("button");
    close.className = "code-scrubber-close";
    close.textContent = "×";
    close.title = "Close (writes the value back into the shader)";
    close.addEventListener("click", () => this.hide());
    head.appendChild(close);
    this.node.appendChild(head);

    const colorTarget = this.mode === "identifier" && t.kind === "identifier" &&
      (t.type === "vec3" || t.type === "vec4") &&
      /colou?r|col/i.test(t.ident.name);
    if (colorTarget) {
      const color = document.createElement("input");
      color.className = "code-scrubber-color";
      color.type = "color";
      color.disabled = !this.previewReady;
      color.title = "Open color picker";
      const toHex = (value: number) => Math.max(0, Math.min(255, Math.round(value * 255))).toString(16).padStart(2, "0");
      color.value = `#${toHex(this.values[0] ?? 0)}${toHex(this.values[1] ?? 0)}${toHex(this.values[2] ?? 0)}`;
      const colorProp = {
        value: this.values.length === 3 ? [...this.values, 1] : this.values.slice(),
        onChange: (value: number[]) => {
          this.values = value.slice(0, this.values.length);
          color.value = `#${toHex(this.values[0] ?? 0)}${toHex(this.values[1] ?? 0)}${toHex(this.values[2] ?? 0)}`;
          this.env.setUniform(this.uniformName, this.values);
        },
      };
      color.addEventListener("click", (event) => {
        event.preventDefault();
        openColorPicker(colorProp, color);
      });
      this.node.appendChild(color);
      return;
    }

    const AXES = ["x", "y", "z", "w"];
    const multi = this.values.length > 1;

    // Bounds live in their own header row rather than on the first slider, so
    // every slider row has the same shape and the tracks line up under each
    // other — otherwise a vec3's x row sat inset from its y and z.
    const bounds = document.createElement("div");
    bounds.className = "code-scrubber-row code-scrubber-bounds";
    if (multi) {
      const spacer = document.createElement("span");
      spacer.className = "code-scrubber-axis";
      bounds.appendChild(spacer);
    }
    const mkBound = (which: "min" | "max") => {
      const input = document.createElement("input");
      input.className = "code-scrubber-bound";
      input.type = "number";
      input.value = String(which === "min" ? this.min : this.max);
      input.title = which === "min" ? "Range minimum" : "Range maximum";
      input.addEventListener("change", () => {
        const nv = parseFloat(input.value);
        if (!isFinite(nv)) return;
        if (which === "min") this.min = nv;
        else this.max = nv;
        this.render();
        this.persistRange();
      });
      return input;
    };
    const span = document.createElement("div");
    span.className = "code-scrubber-boundspan";
    span.append(mkBound("min"), mkBound("max"));
    bounds.appendChild(span);
    const boundsPad = document.createElement("span");
    boundsPad.className = "code-scrubber-value";
    bounds.appendChild(boundsPad);
    this.node.appendChild(bounds);

    this.values.forEach((v, i) => {
      const row = document.createElement("div");
      row.className = "code-scrubber-row";

      if (multi) {
        const axis = document.createElement("span");
        axis.className = "code-scrubber-axis";
        axis.textContent = AXES[i];
        row.appendChild(axis);
      }

      const slider = document.createElement("input");
      slider.className = "code-scrubber-slider";
      slider.type = "range";
      slider.min = String(this.min);
      slider.max = String(this.max);
      slider.step = String((this.max - this.min) / 1000 || 0.001);
      slider.value = String(v);
      slider.disabled = !this.previewReady && this.mode !== "preview";

      // The readout is also the way in: a slider 150px wide cannot express
      // 0.0137, and the range you want is often not the range you have.
      const field = document.createElement("input");
      field.className = "code-scrubber-value code-scrubber-field";
      field.type = "number";
      field.step = slider.step;
      field.value = formatFloat(v);
      field.disabled = !this.previewReady && this.mode !== "preview";
      field.title = "Type an exact value — one outside the range widens it";

      slider.addEventListener("pointerdown", () => {
        if (this.mode !== "preview") return;
        this.cancelSettle();
        this.dragging = true;
      });
      slider.addEventListener("input", () => {
        const nv = parseFloat(slider.value);
        field.value = formatFloat(nv);
        this.onValue(i, nv);
      });
      slider.addEventListener("change", () => {
        if (this.mode === "constant") this.flushConstant();
        else if (!this.dragging) this.scheduleSettle();
      });

      // Live as you type, so the field drives the shader the way the slider
      // does. A half-typed "-" or an empty box parses to NaN and is skipped
      // until it becomes a number again.
      field.addEventListener("input", () => {
        const nv = parseFloat(field.value);
        if (!isFinite(nv)) return;
        slider.value = String(nv);
        this.onValue(i, nv);
      });

      // On commit, a value the track cannot reach grows the range to include
      // it rather than being quietly clamped back onto the end of the slider.
      field.addEventListener("change", () => {
        const nv = parseFloat(field.value);
        if (!isFinite(nv)) {
          field.value = formatFloat(this.values[i]);
          return;
        }
        if (nv < this.min || nv > this.max) {
          this.min = Math.min(this.min, nv);
          this.max = Math.max(this.max, nv);
          this.render();
          this.persistRange();
        }
      });

      field.addEventListener("keydown", (e) => {
        // Escape belongs to the popup, which listens on the node above this.
        if (e.key === "Escape") return;
        if (e.key === "Enter") {
          e.preventDefault();
          field.blur();
        }
        // Everything else stays here rather than reaching the editor beneath.
        e.stopPropagation();
      });

      row.append(slider, field);
      this.node.appendChild(row);
    });
  }

  private show(line: number, column: number): void {
    const monaco = this.env.monaco;
    const getPosition = () => ({
      position: { lineNumber: line, column },
      preference: [
        monaco.editor.ContentWidgetPositionPreference.BELOW,
        monaco.editor.ContentWidgetPositionPreference.ABOVE,
      ],
    });
    if (this.widget) {
      const current = this.widget.getPosition()?.position;
      if (current?.lineNumber === line && current.column === column) return;
      this.widget.getPosition = getPosition;
      this.env.editor.layoutContentWidget(this.widget);
      return;
    }
    this.widget = {
      getId: () => "shaderlibrary.scrubber",
      getDomNode: () => this.node,
      getPosition,
    };
    this.env.editor.addContentWidget(this.widget);
  }

  private hideWidget(): void {
    if (this.widget) {
      this.env.editor.removeContentWidget(this.widget);
      this.widget = null;
    }
  }

  /** Close, writing any scrubbed value back into the source. */
  hide(): void {
    this.releaseDrag();
    this.cancelSettle();
    this.cancelPendingPreview();
    if (this.previewFrame !== null) cancelAnimationFrame(this.previewFrame);
    this.previewFrame = null;
    window.clearTimeout(this.previewTimer);
    this.previewTimer = undefined;
    window.clearTimeout(this.constantTimer);
    this.previewGeneration++;
    // A bake already rewrote the text and recompiled; the target it describes
    // is gone, so committing it would write over the value just baked in.
    if (this.target && !this.baked) this.commit();
    this.baked = false;
    this.hideWidget();
    this.anchorOffset = null;
    this.target = null;
    this.values = [];
    this.original = [];
    this.mode = "preview";
    this.pendingName = "";
    this.previewSpan = null;
    this.previewReady = false;
    this.previewStarted = false;
    this.constantDirty = false;
  }

  dispose(): void {
    this.hide();
    this.cancelSettle();
    window.removeEventListener("pointerup", this.releaseDrag, true);
    window.removeEventListener("pointercancel", this.releaseDrag, true);
  }
}
