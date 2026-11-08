import type * as Monaco from "monaco-editor";
import { foldingBlocks, type FoldingBlock } from "./foldingBlocks";

type Region = { startLineNumber: number; endLineNumber: number; isCollapsed: boolean };
type FoldModel = {
  getRegionsInside(region: null): Region[];
  toggleCollapseState(regions: Region[]): void;
  onDidChange(listener: (event: { collapseStateChanged?: Region[] }) => void): Monaco.IDisposable;
};
type Controller = Monaco.editor.IEditorContribution & { foldingModel?: FoldModel | null; getFoldingModel?(): Promise<FoldModel | null> | null };
type Projection = { injectionOptions?: { attachedData?: unknown }[]; breakOffsets: number[]; breakOffsetsVisibleColumn: number[]; wrappedTextIndentLength: number };
type BreakComputer = { addRequest(...args: unknown[]): void; finalize(): (Projection | null)[] };
type ViewLines = { createLineBreaksComputer(): BreakComputer };
const previewTag = {};

export function setupFolding(monaco: typeof Monaco, editor: Monaco.editor.IStandaloneCodeEditor): void {
  const decorations = editor.createDecorationsCollection();
  const disposables: Monaco.IDisposable[] = [];
  let model: Monaco.editor.ITextModel | null = null;
  let version = -1;
  let blocks: FoldingBlock[] = [];
  let folding: FoldModel | null = null;
  let subscription: Monaco.IDisposable | undefined;
  let generation = 0;
  let applying = false;
  let disposed = false;
  const readOnlyStates = new WeakMap<Monaco.editor.ITextModel, Map<number, boolean>>();
  const padding = editor.getOption(monaco.editor.EditorOption.padding);
  let extraPadding = 0;
  const preserveScroll = (scroll: { scrollTop: number; scrollLeft: number }) => {
    const contentHeight = editor.getContentHeight() - extraPadding;
    const nextPadding = Math.max(0, scroll.scrollTop + editor.getLayoutInfo().height - contentHeight);
    if (nextPadding !== extraPadding) {
      extraPadding = nextPadding;
      editor.updateOptions({ padding: { ...padding, bottom: padding.bottom + extraPadding } });
    }
    editor.setScrollPosition(scroll, monaco.editor.ScrollType.Immediate);
  };
  let restoreWrapping: (() => void) | undefined;
  const scan = () => {
    const next = editor.getModel();
    if (next !== model || next?.getVersionId() !== version) {
      model = next;
      version = next?.getVersionId() ?? -1;
      blocks = next ? foldingBlocks(next.getValue()) : [];
    }
    return blocks;
  };
  const wrapping = () => {
    restoreWrapping?.();
    const lines = (editor as unknown as { _getViewModel?(): { _lines: ViewLines } | null })._getViewModel?.()?._lines;
    if (!lines || typeof lines.createLineBreaksComputer !== "function") return;
    const original = lines.createLineBreaksComputer;
    const compact = function(this: ViewLines) {
      const computer = original.call(this);
      return {
        addRequest: (...args: unknown[]) => computer.addRequest(...args),
        finalize: () => computer.finalize().map(line => {
          if (line?.injectionOptions?.some(injection => injection.attachedData === previewTag)) {
            line.breakOffsets = line.breakOffsets.slice(-1);
            line.breakOffsetsVisibleColumn = line.breakOffsetsVisibleColumn.slice(-1);
            line.wrappedTextIndentLength = 0;
          }
          return line;
        }),
      };
    };
    lines.createLineBreaksComputer = compact;
    restoreWrapping = () => { if (lines.createLineBreaksComputer === compact) lines.createLineBreaksComputer = original; };
  };
  let renderFrame: number | undefined;
  const render = () => {
    if (renderFrame !== undefined) cancelAnimationFrame(renderFrame);
    renderFrame = requestAnimationFrame(() => { renderFrame = undefined; if (!disposed) renderNow(); });
  };
  const renderNow = () => {
    const current = scan();
    if (!model) { decorations.clear(); return; }
    const regions = folding?.getRegionsInside(null) ?? [];
    const ranges: Monaco.editor.IModelDeltaDecoration[] = [];
    for (const block of current) {
      const closed = block.startLine === block.endLine ? readOnlyStates.get(model)?.get(block.start) ?? block.closed : regions.some(region => region.startLineNumber === block.startLine && region.isCollapsed);
      if (!closed) continue;
      const begin = model.getPositionAt(block.start);
      const preview = model.getPositionAt(Math.min(block.previewStart, model.getOffsetAt({ lineNumber: block.startLine, column: model.getLineMaxColumn(block.startLine) })));
      const declarationEnd = model.getPositionAt(block.previewStart);
      const continuation = model.getValue().slice(model.getOffsetAt(preview), block.previewStart).trim().replace(/\s+/g, " ");
      const end = block.startLine === block.endLine ? model.getPositionAt(block.markerEnd || block.end) : model.getPositionAt(model.getOffsetAt({ lineNumber: block.startLine, column: model.getLineMaxColumn(block.startLine) }));
      ranges.push({ range: new monaco.Range(begin.lineNumber, begin.column, declarationEnd.lineNumber, declarationEnd.column), options: {
        inlineClassName: "code-folding-declaration", inlineClassNameAffectsLetterSpacing: true,
      } });
      ranges.push({ range: new monaco.Range(preview.lineNumber, preview.column, end.lineNumber, end.column), options: {
        inlineClassName: "code-folding-hidden", inlineClassNameAffectsLetterSpacing: true, showIfCollapsed: true,
      } });
      ranges.push({ range: new monaco.Range(preview.lineNumber, preview.column, preview.lineNumber, preview.column), options: {
        showIfCollapsed: true,
        before: { content: `${continuation ? " " + continuation : ""}${block.parameters} { ... }`,
          inlineClassName: `code-folding-preview code-folding-block-${block.startLine}`, attachedData: previewTag,
          cursorStops: monaco.editor.InjectedTextCursorStops.None, inlineClassNameAffectsLetterSpacing: true },
      } });
    }
    decorations.set(ranges);
  };
  const write = (changed: { block: FoldingBlock; closed: boolean }[]) => {
    const text = editor.getModel();
    if (!text) return;
    if (editor.getOption(monaco.editor.EditorOption.readOnly)) {
      const states = readOnlyStates.get(text) ?? new Map<number, boolean>();
      changed.forEach(({ block, closed }) => states.set(block.start, closed));
      readOnlyStates.set(text, states);
      return;
    }
    const edits = changed.map(({ block, closed }) => {
      const start = text.getPositionAt(block.markerStart);
      const end = text.getPositionAt(block.markerEnd);
      return { range: new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column), text: closed ? "  /*-*/" : "" };
    }).filter(edit => text.getValueInRange(edit.range) !== edit.text);
    if (!edits.length) return;
    const scroll = { scrollTop: editor.getScrollTop(), scrollLeft: editor.getScrollLeft() };
    editor.pushUndoStop();
    editor.executeEdits("folding", edits);
    editor.pushUndoStop();
    preserveScroll(scroll);
  };
  let normalizationQueued = false;
  const normalizeMarkers = () => {
    if (normalizationQueued) return;
    normalizationQueued = true;
    queueMicrotask(() => {
      normalizationQueued = false;
      const text = editor.getModel();
      if (disposed || !text || editor.getOption(monaco.editor.EditorOption.readOnly)) return;
      const source = text.getValue();
      const edits = scan().flatMap(block => {
        const markers = source.slice(block.markerStart, block.markerEnd);
        const matches = [...markers.matchAll(/\/\*[+-]\*\//g)];
        if (matches.length < 2 || matches.some(match => match[0] !== "/*-*/")) return [];
        const start = text.getPositionAt(block.markerStart + matches[0].index + matches[0][0].length);
        const end = text.getPositionAt(block.markerEnd);
        return [{ range: new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column), text: "" }];
      });
      if (edits.length) editor.executeEdits("folding-normalize", edits);
    });
  };
  const restore = async () => {
    const request = ++generation;
    const text = editor.getModel();
    const controller = editor.getContribution<Controller>("editor.contrib.folding");
    const next = controller?.foldingModel ?? await controller?.getFoldingModel?.();
    if (disposed || request !== generation || text !== editor.getModel()) return;
    if (next !== folding) {
      subscription?.dispose();
      folding = next ?? null;
      subscription = folding?.onDidChange(event => {
        if (applying) return;
        if (event.collapseStateChanged) {
          const current = scan();
          write(event.collapseStateChanged.flatMap(region => {
            const block = current.find(block => block.startLine === region.startLineNumber);
            return block ? [{ block, closed: region.isCollapsed }] : [];
          }));
          render();
        } else void restore();
      });
    }
    const current = scan();
    const regions = folding?.getRegionsInside(null) ?? [];
    const changes = regions.filter(region => {
      const block = current.find(block => block.startLine === region.startLineNumber);
      return block && (readOnlyStates.get(text!)?.get(block.start) ?? block.closed) !== region.isCollapsed;
    });
    const scroll = { scrollTop: editor.getScrollTop(), scrollLeft: editor.getScrollLeft() };
    applying = true;
    try { if (changes.length) folding?.toggleCollapseState(changes); } finally { applying = false; }
    render();
    preserveScroll(scroll);
  };
  const set = (selected: FoldingBlock[], closed: boolean) => {
    if (!selected.length) return;
    const scroll = { scrollTop: editor.getScrollTop(), scrollLeft: editor.getScrollLeft() };
    if (editor.getOption(monaco.editor.EditorOption.readOnly)) {
      write(selected.map(block => ({ block, closed })));
      const regions = folding?.getRegionsInside(null).filter(region => selected.some(block => block.startLine === region.startLineNumber) && region.isCollapsed !== closed) ?? [];
      applying = true;
      try { folding?.toggleCollapseState(regions); } finally { applying = false; }
      render();
    } else write(selected.map(block => ({ block, closed })));
    preserveScroll(scroll);
  };
  disposables.push(editor.onKeyDown(event => {
    const closed = event.keyCode === monaco.KeyCode.LeftArrow;
    if ((!closed && event.keyCode !== monaco.KeyCode.RightArrow) || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return;
    const text = editor.getModel();
    const selections = editor.getSelections();
    if (!text || !selections?.length) return;
    const selected = scan().filter(block => selections.some(selection => {
      if (!selection.isEmpty()) return block.startLine >= selection.startLineNumber && block.startLine <= selection.endLineNumber - (selection.endColumn === 1 ? 1 : 0);
      const position = selection.getPosition();
      const offset = text.getOffsetAt(position);
      const headerLine = position.lineNumber >= block.startLine && position.lineNumber <= text.getPositionAt(block.open).lineNumber;
      return headerLine || offset >= block.close && offset <= block.end;
    }));
    if (!selected.length) return;
    event.preventDefault();
    event.stopPropagation();
    set(selected, closed);
  }));
  const click = (event: MouseEvent) => {
    if (event.button || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target instanceof Element ? event.target.closest(".code-folding-preview") : null;
    const line = /code-folding-block-(\d+)/.exec(target?.getAttribute("class") ?? "");
    if (!line) return;
    const block = scan().find(block => block.startLine === Number(line[1]));
    if (!block) return;
    event.preventDefault();
    event.stopPropagation();
    set([block], false);
  };
  const root = editor.getContainerDomNode();
  let gutterScroll: { scrollTop: number; scrollLeft: number } | undefined;
  const captureGutter = (event: PointerEvent) => {
    gutterScroll = event.target instanceof Element && event.target.closest('[class*="codicon-folding-"]')
      ? { scrollTop: editor.getScrollTop(), scrollLeft: editor.getScrollLeft() } : undefined;
  };
  const releaseGutter = () => { queueMicrotask(() => { gutterScroll = undefined; }); };
  root.addEventListener("pointerdown", captureGutter, true);
  root.addEventListener("click", releaseGutter);
  root.addEventListener("mousedown", click, true);
  wrapping();
  disposables.push(editor.onDidChangeModel(() => {
    subscription?.dispose();
    folding = null;
    decorations.clear();
    extraPadding = 0;
    editor.updateOptions({ padding });
    wrapping();
    queueMicrotask(() => { if (!disposed) { wrapping(); void restore(); } });
  }));
  disposables.push(editor.onDidChangeConfiguration(event => {
    if (!event.hasChanged(monaco.editor.EditorOption.readOnly)) return;
    const current = editor.getModel();
    if (current && !editor.getOption(monaco.editor.EditorOption.readOnly)) readOnlyStates.delete(current);
    void restore();
  }));
  disposables.push(editor.onDidChangeModelContent(() => { const current = editor.getModel(); if (current) readOnlyStates.delete(current); normalizeMarkers(); render(); void restore(); }));
  disposables.push(editor.onDidChangeHiddenAreas(() => {
    if (gutterScroll) { const scroll = gutterScroll; gutterScroll = undefined; preserveScroll(scroll); }
    render();
  }));
  disposables.push(editor.onDidDispose(() => {
    disposed = true;
    if (renderFrame !== undefined) cancelAnimationFrame(renderFrame);
    generation++;
    subscription?.dispose();
    disposables.forEach(disposable => disposable.dispose());
    root.removeEventListener("mousedown", click, true);
    root.removeEventListener("pointerdown", captureGutter, true);
    root.removeEventListener("click", releaseGutter);
    restoreWrapping?.();
    decorations.clear();
  }));
  void restore();
}
