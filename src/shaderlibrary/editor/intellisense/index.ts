import { foldedHoverPosition } from "../foldingBlocks";
import { renderMarkdown } from 'monaco-editor/esm/vs/base/browser/markdownRenderer.js';
import type * as Monaco from 'monaco-editor';
import { fuzzyScoreGracefulAggressive } from 'monaco-editor/esm/vs/base/common/filters.js';
import { maskNonCode } from './lexical';

type Context = { openInclude?(name: string, line: number, column: number): Promise<void>; dockCodePopup?: boolean; floatingPopup?: boolean; floatingPopupUnderCaret?: boolean; floatingPopupStaysOnCaret?: boolean; transparentPopup?: boolean; popupOnHover?: boolean; showOriginOnPopup?: boolean; trimSuggestionsExtensionMacros?: boolean; trimSuggestionsBuiltinLimits?: boolean; scope(): string | null; resolveInclude(name: string): string | undefined };
type Pending = { resolve(value: any): void; timer: ReturnType<typeof setTimeout>; cancellation?: Monaco.IDisposable };

export async function loadExperimentalIntellisense() {
  await Promise.all([
    import('monaco-editor/esm/vs/editor/contrib/suggest/browser/suggestController.js'),
    import('monaco-editor/esm/vs/editor/contrib/parameterHints/browser/parameterHints.js'),
    import('monaco-editor/esm/vs/editor/contrib/gotoSymbol/browser/link/goToDefinitionAtPosition.js'),
  ]);
}

export function setupExperimentalIntellisense(monaco: typeof Monaco, editor: Monaco.editor.IStandaloneCodeEditor, context: Context) {
  let enabled = localStorage.getItem('code_suggestions') !== '0';
  const control = document.createElement('label');
  control.id = 'code-suggestions';
  control.title = 'Enable code completion and parameter hints';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.id = 'code-suggestions-input';
  input.checked = enabled;
  const text = document.createElement('small');
  text.textContent = 'code suggestions';
  control.append(input, text);
  document.getElementById('code-compile')?.after(control);
  const transparent = context.transparentPopup === true;
  const docked = context.dockCodePopup !== false;
  const floating = context.floatingPopup !== false;
  let explain = localStorage.getItem('explain_code') !== '0';
  const dock = document.createElement('div');
  dock.id = 'code-explanation';
  const resizeHandle = document.createElement('div');
  resizeHandle.id = 'code-explanation-resize-handle';
  resizeHandle.title = 'Resize code explanation';
  const label = document.createElement('label');
  label.id = 'code-explain';
  const toggle = document.createElement('input');
  toggle.type = 'checkbox';
  toggle.checked = explain;
  const caption = document.createElement('small');
  caption.textContent = 'explain code';
  label.append(toggle, caption);
  if (docked) {
    document.getElementById('code-actions')?.after(dock, resizeHandle);
  }
  if (docked || floating) control.after(label);
  const editorMount = editor.getDomNode()?.parentElement;
  const container = dock.parentElement;
  let dockHeight = Number.parseFloat(localStorage.getItem('code_explanation_height') ?? '');
  const applyDockHeight = (height: number) => {
    const lineHeight = Number.parseFloat(getComputedStyle(dock).lineHeight) || editor.getOption(monaco.editor.EditorOption.lineHeight);
    const available = dock.clientHeight + (editorMount?.clientHeight ?? 0);
    dockHeight = Math.max(lineHeight, Math.min(height, Math.max(lineHeight, available - lineHeight * 4)));
    dock.style.setProperty('--code-explanation-height', `${dockHeight}px`);
  };
  let drag: { y: number; height: number } | undefined;
  resizeHandle.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    drag = { y: event.clientY, height: dock.getBoundingClientRect().height };
    resizeHandle.classList.add('dragging');
    resizeHandle.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  resizeHandle.addEventListener('pointermove', event => {
    if (drag) applyDockHeight(drag.height + event.clientY - drag.y);
  });
  const endResize = () => {
    if (!drag) return;
    drag = undefined;
    resizeHandle.classList.remove('dragging');
    if (Number.isFinite(dockHeight)) localStorage.setItem('code_explanation_height', String(dockHeight));
  };
  resizeHandle.addEventListener('pointerup', endResize);
  resizeHandle.addEventListener('pointercancel', endResize);
  resizeHandle.addEventListener('lostpointercapture', endResize);
  const resizeObserver = new ResizeObserver(() => {
    if (Number.isFinite(dockHeight) && dock.checkVisibility()) applyDockHeight(dockHeight);
  });
  if (container) resizeObserver.observe(container);
  let revision = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dockToken: Monaco.CancellationTokenSource | undefined;
  let rendered: ReturnType<typeof renderMarkdown> | undefined;
  const clearDock = () => {
    revision++;
    dockToken?.dispose(true);
    rendered?.dispose();
    rendered = undefined;
    dock.replaceChildren();
  };
  const disposables: Monaco.IDisposable[] = [];
  type NavigationPoint = { selection: Monaco.Selection; scrollTop: number; scrollLeft: number };
  const navigationHistory = new Map<Monaco.editor.ITextModel, NavigationPoint[]>();
  let navigating = false;
  const captureNavigationPoint = (): NavigationPoint | undefined => {
    const selection = editor.getSelection();
    return selection ? { selection, scrollTop: editor.getScrollTop(), scrollLeft: editor.getScrollLeft() } : undefined;
  };
  const rememberNavigationPoint = (model: Monaco.editor.ITextModel, point: NavigationPoint) => {
    const history = navigationHistory.get(model) ?? [];
    if (!history.at(-1)?.selection.equalsSelection(point.selection)) history.push(point);
    if (history.length > 100) history.shift();
    navigationHistory.set(model, history);
  };
  const navigateToDefinition = (position: Monaco.Position) => {
    const model = editor.getModel();
    const point = captureNavigationPoint();
    if (model && point) rememberNavigationPoint(model, point);
    navigating = true;
    try {
      editor.setPosition(position);
    } finally {
      navigating = false;
    }
    editor.revealPositionInCenterIfOutsideViewport(position, monaco.editor.ScrollType.Immediate);
    editor.focus();
    editor.getContribution<Monaco.editor.IEditorContribution & { hideContentHover(): void }>('editor.contrib.contentHover')?.hideContentHover();
  };
  const suggestionController = editor.getContribution<Monaco.editor.IEditorContribution & { cancelSuggestWidget(): void; triggerSuggest(onlyFrom?: Set<Monaco.languages.CompletionItemProvider>, auto?: boolean): void; widget?: { value: {
    _setDetailsVisible(value: boolean): void;
    element: { domNode: HTMLElement };
    onDidFocus: Monaco.IEvent<unknown>;
    getFocusedItem(): { item: { completion: Monaco.languages.CompletionItem } } | undefined;
    _details: { placeAtAnchor(anchor: HTMLElement, preferAlignAtTop: boolean): void; getDomNode(): HTMLElement };
  } } }>('editor.contrib.suggestController');
  const suggestionWidget = suggestionController?.widget?.value;
  suggestionWidget?._setDetailsVisible(true);
  disposables.push(editor.addAction({
    id: 'glsl-intellisense.acceptSuggestionOnTab',
    label: 'Accept GLSL suggestion on Tab',
    keybindings: [monaco.KeyCode.Tab],
    precondition: 'suggestWidgetVisible && suggestWidgetHasFocusedSuggestion && textInputFocus',
    run() {
      const completion = suggestionWidget?.getFocusedItem()?.item.completion;
      const isFunction = completion?.kind === monaco.languages.CompletionItemKind.Function || completion?.kind === monaco.languages.CompletionItemKind.Constructor;
      if (!completion || !isFunction) {
        editor.trigger('glsl-intellisense', 'acceptSelectedSuggestion', {});
        return;
      }
      const insertText = completion.insertText;
      const additionalTextEdits = completion.additionalTextEdits;
      completion.insertText = insertText.replace(/\(\)$/, '');
      if (!completion.insertText.includes('(')) completion.insertText += '(';
      const model = editor.getModel();
      if (model && completion.insertText.endsWith('(')) {
        const edits: Monaco.languages.TextEdit[] = [];
        for (const selection of editor.getSelections() ?? []) {
          const position = selection.getPosition();
          const opening = model.getLineContent(position.lineNumber).slice(position.column - 1).match(/^[\t ]*\(/);
          if (opening) edits.push({ range: new monaco.Range(position.lineNumber, position.column, position.lineNumber, position.column + opening[0].length), text: '' });
        }
        if (edits.length) completion.additionalTextEdits = [...additionalTextEdits ?? [], ...edits];
      }
      try {
        editor.trigger('glsl-intellisense', 'acceptSelectedSuggestion', {});
      } finally {
        completion.insertText = insertText;
        completion.additionalTextEdits = additionalTextEdits;
      }
      editor.trigger('glsl-intellisense', 'editor.action.triggerParameterHints', {});
    },
  }));
  let suggestionFrame: number | undefined;
  if (suggestionWidget) {
    const details = suggestionWidget._details;
    const placeAtAnchor = details.placeAtAnchor;
    details.placeAtAnchor = function (anchor, preferAlignAtTop) {
      const row = anchor.querySelector<HTMLElement>('.monaco-list-row.focused');
      if (!row) return placeAtAnchor.call(this, anchor, preferAlignAtTop);
      const bounds = anchor.getBoundingClientRect();
      const selected = row.getBoundingClientRect();
      const alignedAnchor = new Proxy(anchor, {
        get(target, property) {
          if (property === 'getBoundingClientRect') return () => new DOMRect(bounds.left, selected.top, bounds.width, selected.height);
          return Reflect.get(target, property, target);
        },
      });
      placeAtAnchor.call(this, alignedAnchor, true);
    };
    const alignSuggestionDetails = () => {
      if (suggestionFrame !== undefined) return;
      suggestionFrame = requestAnimationFrame(() => {
        suggestionFrame = undefined;
        if (details.getDomNode().isConnected) details.placeAtAnchor(suggestionWidget.element.domNode, true);
      });
    };
    disposables.push(suggestionWidget.onDidFocus(alignSuggestionDetails));
    suggestionWidget.element.domNode.addEventListener('scroll', alignSuggestionDetails, true);
    disposables.push({ dispose() {
      suggestionWidget.element.domNode.removeEventListener('scroll', alignSuggestionDetails, true);
      details.placeAtAnchor = placeAtAnchor;
      if (suggestionFrame !== undefined) cancelAnimationFrame(suggestionFrame);
    } });
  }
  type FloatingEntry = { position: Monaco.Position; model: Monaco.editor.ITextModel; version: number; node: HTMLElement; token: Monaco.CancellationTokenSource; tracking: ReturnType<typeof trackDefinition>; rendered?: ReturnType<typeof renderMarkdown>; word: Monaco.Range };
  const floatingPopups = new Map<string, FloatingEntry>();
  const hoveredSymbolHighlight = editor.createDecorationsCollection();
  const caretSymbolHighlight = editor.createDecorationsCollection();
  const updateCaretHighlight = () => {
    const model = editor.getModel();
    const decorations: Monaco.editor.IModelDeltaDecoration[] = [];
    if (explain && model) {
      for (const selection of editor.getSelections() ?? []) {
        const position = selection.getPosition();
        const word = model.getWordAtPosition(position);
        if (word && /^[A-Za-z_]/.test(word.word)) decorations.push({
          range: new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn),
          options: { inlineClassName: 'code-popup-hovered-symbol' },
        });
      }
    }
    caretSymbolHighlight.set(decorations);
  };
  disposables.push(editor.onDidChangeCursorSelection(updateCaretHighlight));
  disposables.push(editor.onDidChangeModelContent(updateCaretHighlight));
  disposables.push(editor.onDidChangeModel(updateCaretHighlight));
  updateCaretHighlight();
  let popupSequence = 0;
  let popupPositionFrame: number | undefined;
  const positionFloatingPopup = () => {
    popupPositionFrame = undefined;
    const node = editor.getDomNode();
    if (!node) return;
    const bounds = node.getBoundingClientRect();
    const viewportTop = window.visualViewport?.offsetTop ?? 0;
    const viewportBottom = viewportTop + (window.visualViewport?.height ?? window.innerHeight);
    for (const entry of floatingPopups.values()) {
      const underCaret = context.floatingPopupUnderCaret === true;
      const anchor = editor.getScrolledVisiblePosition(underCaret ? entry.word.getStartPosition() : { lineNumber: entry.position.lineNumber, column: entry.model.getLineMaxColumn(entry.position.lineNumber) });
      if (!anchor) continue;
      const left = `${bounds.left + anchor.left}px`;
      const top = `${Math.max(viewportTop, Math.min(bounds.top + anchor.top + (underCaret ? anchor.height : 0), viewportBottom - entry.node.getBoundingClientRect().height))}px`;
      if (entry.node.style.getPropertyValue('--code-popup-left') !== left) entry.node.style.setProperty('--code-popup-left', left);
      if (entry.node.style.getPropertyValue('--code-popup-top') !== top) entry.node.style.setProperty('--code-popup-top', top);
    }
  };
  const schedulePopupPosition = () => {
    if (floating && popupPositionFrame === undefined) popupPositionFrame = requestAnimationFrame(positionFloatingPopup);
  };
  const syncPopupFontSize = () => {
    editor.getDomNode()?.style.setProperty('--code-popup-font-size', `${editor.getOption(monaco.editor.EditorOption.fontSize)}px`);
    schedulePopupPosition();
  };
  syncPopupFontSize();
  disposables.push(editor.onDidChangeConfiguration(event => {
    if (event.hasChanged(monaco.editor.EditorOption.fontSize)) syncPopupFontSize();
  }));
  const popupResizeObserver = new ResizeObserver(schedulePopupPosition);
  if (floating) {
    disposables.push(editor.onDidScrollChange(schedulePopupPosition));
    disposables.push(editor.onDidLayoutChange(schedulePopupPosition));
    window.addEventListener('resize', schedulePopupPosition);
    window.visualViewport?.addEventListener('resize', schedulePopupPosition);
    window.visualViewport?.addEventListener('scroll', schedulePopupPosition);
  }
  const trackDefinition = (selector: string, linkDefinition: boolean) => {
    const definitionHighlight = editor.createDecorationsCollection();
    let definition: { model: Monaco.editor.ITextModel; version: number; range: Monaco.Range; label: string; highlight: boolean } | undefined;
    let linkedPopup: HTMLElement | undefined;
    let highlightedLabel: string | undefined;
    let inspectionFrame: number | undefined;
    const jumpToDefinition = (event: Event) => {
      if (event instanceof KeyboardEvent && event.key !== 'Enter' && event.key !== ' ') return;
      if (!definition || editor.getModel() !== definition.model || definition.model.isDisposed() || definition.model.getVersionId() !== definition.version) return;
      event.preventDefault();
      event.stopPropagation();
      const position = definition.range.getEndPosition();
      navigateToDefinition(position);
    };
    const unlinkPopup = () => {
      if (!linkedPopup) return;
      linkedPopup.removeEventListener('click', jumpToDefinition);
      linkedPopup.removeEventListener('keydown', jumpToDefinition);
      linkedPopup.removeAttribute('role');
      linkedPopup.removeAttribute('tabindex');
      linkedPopup.removeAttribute('aria-label');
      linkedPopup.classList.remove('code-definition-link');
      linkedPopup = undefined;
    };
    const clearDefinition = () => {
      definition = undefined;
      unlinkPopup();
      if (highlightedLabel !== undefined) {
        highlightedLabel = undefined;
        definitionHighlight.clear();
      }
    };
    const syncDefinition = () => {
      inspectionFrame = undefined;
      if (!definition) return;
      const popup = [...document.querySelectorAll<HTMLElement>(selector)].find(node => node.checkVisibility() && node.textContent?.replace(/\u00a0/g, ' ').includes(definition!.label));
      if (!popup) {
        if (linkedPopup) {
          clearDefinition();
          return;
        }
        unlinkPopup();
        if (highlightedLabel !== undefined) {
          highlightedLabel = undefined;
          definitionHighlight.clear();
        }
        return;
      }
      if (linkDefinition) {
        const code = popup.querySelector<HTMLElement>('.monaco-tokenized-source') ?? popup;
        if (linkedPopup !== code) {
          unlinkPopup();
          linkedPopup = code;
          code.classList.add('code-definition-link');
          code.setAttribute('role', 'link');
          code.setAttribute('tabindex', '0');
          code.setAttribute('aria-label', `Go to definition at line ${definition.range.startLineNumber}`);
          code.addEventListener('click', jumpToDefinition);
          code.addEventListener('keydown', jumpToDefinition);
        }
      }
      if (!definition.highlight && highlightedLabel !== undefined) {
        highlightedLabel = undefined;
        definitionHighlight.clear();
      } else if (definition.highlight && highlightedLabel !== definition.label) {
        highlightedLabel = definition.label;
        definitionHighlight.set([{ range: definition.range, options: { inlineClassName: 'clearer-error-token' } }]);
      }
    };
    const observer = new MutationObserver(() => {
      if (definition && inspectionFrame === undefined) inspectionFrame = requestAnimationFrame(syncDefinition);
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] });
    return {
      get definition() { return definition; },
      set definition(value) { definition = value; if (value && inspectionFrame === undefined) inspectionFrame = requestAnimationFrame(syncDefinition); },
      clear: clearDefinition,
      dispose() {
        observer.disconnect();
        if (inspectionFrame !== undefined) cancelAnimationFrame(inspectionFrame);
        clearDefinition();
      },
    };
  };
  const dockDefinition = trackDefinition('#code-explanation', true);
  const removeFloatingPopup = (key: string) => {
    const entry = floatingPopups.get(key);
    if (!entry) return;
    floatingPopups.delete(key);
    if (key === 'hover') hoveredSymbolHighlight.clear();
    entry.token.dispose(true);
    entry.tracking.dispose();
    entry.rendered?.dispose();
    popupResizeObserver.unobserve(entry.node);
    entry.node.remove();
  };
  const clearFloatingPopups = () => {
    for (const key of floatingPopups.keys()) removeFloatingPopup(key);
  };
  const clearDefinition = () => {
    dockDefinition.clear();
    clearFloatingPopups();
  };
  const pending = new Map<number, Pending>();
  let worker: Worker | undefined;
  let sequence = 0;
  const stop = () => {
    clearDefinition();
    clearDock();
    worker?.terminate();
    worker = undefined;
    for (const request of pending.values()) { clearTimeout(request.timer); request.cancellation?.dispose(); request.resolve(undefined); }
    pending.clear();
  };
  const syncEnabled = () => {
    editor.updateOptions({
      fixedOverflowWidgets: true,
      hover: { enabled: false, delay: 0 },
      quickSuggestions: enabled ? { other: true, comments: false, strings: false } : false,
      suggestOnTriggerCharacters: enabled,
      parameterHints: { enabled },
      wordBasedSuggestions: enabled ? 'currentDocument' : 'off',
      suggestSelection: 'first',
    });
    dock.hidden = !explain;
    resizeHandle.hidden = dock.hidden;
    if (!dock.hidden && docked && Number.isFinite(dockHeight)) applyDockHeight(dockHeight);
    if (!enabled) {
      editor.trigger('glsl-intellisense', 'hideSuggestWidget', {});
      editor.trigger('glsl-intellisense', 'closeParameterHints', {});
      editor.getContribution<Monaco.editor.IEditorContribution & { hideContentHover(): void }>('editor.contrib.contentHover')?.hideContentHover();
    }
  };
  input.addEventListener('change', () => {
    enabled = input.checked;
    localStorage.setItem('code_suggestions', enabled ? '1' : '0');
    syncEnabled();
  });
  syncEnabled();
  const request = (source: string, offset: number | number[], kind: string, token?: Monaco.CancellationToken) => new Promise<any>(resolve => {
    if (token?.isCancellationRequested) { resolve(undefined); return; }
    if (!worker) {
      worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }) => {
        if (data.error) console.warn('Experimental GLSL IntelliSense:', data.error);
        const entry = pending.get(data.id);
        if (!entry) return;
        clearTimeout(entry.timer);
        entry.cancellation?.dispose();
        pending.delete(data.id);
        entry.resolve(data.error ? undefined : data.result ?? null);
      };
      worker.onerror = event => { console.warn('Experimental GLSL IntelliSense worker:', event.message); stop(); };
    }
    const id = ++sequence;
    const entry: Pending = { resolve, timer: setTimeout(stop, 5000) };
    pending.set(id, entry);
    entry.cancellation = token?.onCancellationRequested(() => {
      clearTimeout(entry.timer);
      pending.delete(id);
      worker?.postMessage({ id, kind: 'cancel' });
      entry.cancellation?.dispose();
      resolve(undefined);
    });
    try {
      worker.postMessage({ id, source, offset: Array.isArray(offset) ? undefined : offset, offsets: Array.isArray(offset) ? offset : undefined, kind });
    } catch {
      stop();
    }
  });
  const snapshot = (model: Monaco.editor.ITextModel) => {
    const root = model.getValue();
    const scope = context.scope();
    const read = (name: string) => {
      const live = monaco.editor.getModels().find(candidate => candidate.uri.scheme === 'shaderlibrary' && candidate.uri.path.split('/').pop() === name && (!scope || candidate.uri.path.includes(`/${scope}/`)));
      return live?.getValue() ?? context.resolveInclude(name);
    };
    const expanded = new Set<string>(['common.frag']);
    const includes: { start: number; end: number; name: string; line?: number; original: number }[] = [];
    const segments: { start: number; end: number; original: number }[] = [];
    let source = '';
    const expand = (content: string, name: string, line?: number, depth = 0) => {
      const pattern = /^[\t ]*#\s*include\s+["<]([^">]+)[">].*$/gm;
      let offset = 0;
      const append = (text: string, original: number) => {
        const start = source.length;
        source += text;
        if (text.length) includes.push({ start, end: source.length, name, line, original });
      };
      for (const match of content.matchAll(pattern)) {
        append(content.slice(offset, match.index), offset);
        const child = match[1];
        if (depth < 16 && !expanded.has(child)) {
          expanded.add(child);
          expand(read(child) ?? '', child, line, depth + 1);
        }
        offset = match.index! + match[0].length;
      }
      append(content.slice(offset), offset);
    };
    expand(read('common.frag') ?? '#version 300 es', 'common.frag');
    source += '\n';
    let original = 0;
    for (const line of root.split(/(?<=\n)/)) {
      const match = line.match(/^[\t ]*#\s*include\s+["<]([^">]+)[">]/);
      if (match) {
        const name = match[1];
        if (!expanded.has(name)) {
          expanded.add(name);
          expand(read(name) ?? '', name, model.getPositionAt(original).lineNumber);
        }
        source += '\n';
      } else { segments.push({ start: source.length, end: source.length + line.length, original }); source += line; }
      original += line.length;
    }
    return {
      source,
      includeTarget: (n: number) => {
        const include = includes.find(s => n >= s.start && n < s.end);
        if (!include?.line || include.name === 'common.frag') return undefined;
        const content = read(include.name) ?? '';
        const before = content.slice(0, include.original + n - include.start);
        const lines = before.split('\n');
        return { name: include.name, line: lines.length, column: lines[lines.length - 1].length + 1 };
      },
      includeDefinition: (n: number) => {
        const include = includes.find(s => n >= s.start && n < s.end);
        if (!include?.line || include.name === 'common.frag') return undefined;
        const text = model.getLineContent(include.line);
        const start = model.getOffsetAt(new monaco.Position(include.line, text.search(/\S/) + 1));
        return { start, end: start + text.trimStart().length - 1 };
      },
      includedSource: (n: number) => {
        const include = includes.find(s => n >= s.start && n < s.end);
        if (!include) return undefined;
        return include.line === undefined || include.name === 'common.frag'
          ? 'Included by this app (common.frag)'
          : `Another file (${include.name}, included in Line ${include.line})`;
      },
      offset: (n: number) => { const segment = segments.find(s => n >= s.original && n <= s.original + s.end - s.start); return segment ? segment.start + n - segment.original : source.length; },
      original: (n: number) => { const segment = segments.find(s => n >= s.start && n <= s.end); return segment ? segment.original + n - segment.start : undefined; },
    };
  };
  const run = async (model: Monaco.editor.ITextModel, position: Monaco.Position, kind: string, token: Monaco.CancellationToken) => {
    const active = () => kind === 'definition' || kind === 'completion' || (kind === 'hover' ? explain : enabled);
    if (!active() || model.isDisposed() || editor.getModel() !== model || token.isCancellationRequested) return null;
    const version = model.getVersionId();
    const scope = context.scope();
    const input = snapshot(model);
    const word = kind === 'definition' ? model.getWordAtPosition(position) : null;
    const lookupPosition = word ? new monaco.Position(position.lineNumber, word.startColumn) : position;
    let result = await request(input.source, input.offset(model.getOffsetAt(lookupPosition)), kind, token);
    if (!active() || token.isCancellationRequested || model.isDisposed() || model.getVersionId() !== version || editor.getModel() !== model || context.scope() !== scope || snapshot(model).source !== input.source) return null;
    if (kind === 'hover' && result === null) {
      const name = model.getWordAtPosition(position)?.word;
      if (name) {
        const clean = input.source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, text => text.replace(/[^\r\n]/g, ' '));
        const directives = [...clean.matchAll(/^[\t ]*#\s*(define|undef)\s+([A-Za-z_]\w*)([^\r\n]*(?:\\\r?\n[^\r\n]*)*)/gm)];
        const macro = directives.filter(match => match[2] === name && match.index! < input.offset(model.getOffsetAt(position))).pop();
        if (macro?.[1] === 'define') {
          const start = macro.index! + macro[0].indexOf(name, macro[0].indexOf('define') + 6);
          result = { contents: { value: '```glsl\n#define ' + name + macro[3] + '\n```' }, definition: { start, end: start + name.length - 1, name }, origin: 'This file' };
        }
      }
    }
    if (kind === 'completion' && result) {
      result = result.map((item: any) => {
        if (item.kind === 9) return item;
        const included = item.definitionOffset !== undefined && input.original(item.definitionOffset) === undefined;
        const origin = included && item.origin !== 'GLSL Specification' ? input.includedSource(item.definitionOffset) ?? item.origin : item.origin;
        const priority = origin === 'This function' ? 0 : origin === 'This file' ? 1 : included ? item.constant ? 3 : 2 : 4;
        const definitionOffset = item.definitionOffset === undefined ? undefined : input.original(item.definitionOffset);
        const source = definitionOffset === undefined ? origin : `This file (Line ${model.getPositionAt(definitionOffset).lineNumber})`;
        return { ...item, origin, source, sortText: `${priority}:${item.label}` };
      });
    }
    if ((kind === 'hover' || kind === 'definition') && result?.definition) {
      if (kind === 'definition') result.includeTarget = input.includeTarget(result.definition.start);
      const include = kind === 'definition' ? input.includeDefinition(result.definition.start) : undefined;
      const start = input.original(result.definition.start) ?? include?.start;
      const end = input.original(result.definition.end) ?? include?.end;
      if (start === undefined && result.origin === 'This file') result.origin = input.includedSource(result.definition.start) ?? result.origin;
      result.definition = start !== undefined && end !== undefined ? { start, end, name: result.definition.name } : undefined;
      if (kind === 'definition' && result.definition) {
        const word = model.getWordAtPosition(position);
        const offset = model.getOffsetAt(word ? new monaco.Position(position.lineNumber, word.startColumn) : position);
        if (offset >= result.definition.start && offset <= result.definition.end) return null;
      }
    }
    return result;
  };
  let pendingNavigation: { model: Monaco.editor.ITextModel; point: NavigationPoint; target: Monaco.Range } | undefined;
  disposables.push(editor.onDidChangeCursorSelection(event => {
    const pending = pendingNavigation;
    pendingNavigation = undefined;
    if (navigating) return;
    if (pending && editor.getModel() === pending.model && pending.target.containsPosition(event.selection.getPosition())) rememberNavigationPoint(pending.model, pending.point);
  }));
  disposables.push(editor.onDidChangeModel(() => {
    pendingNavigation = undefined;
    navigationHistory.clear();
  }));
  let navigationSource = editor.getModel()?.getValue() ?? '';
  disposables.push(editor.onDidChangeModel(() => { navigationSource = editor.getModel()?.getValue() ?? ''; }));
  disposables.push(editor.onDidChangeModelContent(event => {
    const markersOnly = event.changes.every(change => {
      const removed = navigationSource.slice(change.rangeOffset, change.rangeOffset + change.rangeLength);
      return /^(?:[ \t]|\/\*[+-]\*\/)*$/.test(removed) && /^(?:[ \t]|\/\*[+-]\*\/)*$/.test(change.text);
    });
    navigationSource = editor.getModel()?.getValue() ?? '';
    if (!markersOnly) { pendingNavigation = undefined; navigationHistory.clear(); }
  }));
  disposables.push(monaco.editor.registerEditorOpener({
    async openCodeEditor(_source, resource, selection) {
      if (resource.scheme !== 'shaderlibrary-include' || !context.openInclude) return false;
      const line = selection && ('startLineNumber' in selection ? selection.startLineNumber : selection.lineNumber) || 1;
      const column = selection && ('startColumn' in selection ? selection.startColumn : selection.column) || 1;
      await context.openInclude(decodeURIComponent(resource.path.slice(1)), line, column);
      return true;
    },
  }));
  disposables.push(monaco.languages.registerDefinitionProvider('glsl', {
    async provideDefinition(model, position, token) {
      const point = editor.getPosition()?.equals(position) ? captureNavigationPoint() : undefined;
      const result = await run(model, position, 'definition', token);
      if (result?.includeTarget && context.openInclude) {
        const target = result.includeTarget;
        return { uri: monaco.Uri.parse(`shaderlibrary-include:///${encodeURIComponent(target.name)}`), range: new monaco.Range(target.line, target.column, target.line, target.column) };
      }
      if (!result?.definition) return null;
      const start = model.getPositionAt(result.definition.start);
      const end = model.getPositionAt(result.definition.end + 1);
      const range = new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column);
      if (point && editor.getSelection()?.equalsSelection(point.selection)) pendingNavigation = { model, point, target: range };
      return { uri: model.uri, range };
    },
  }));
  let keyboardNavigationToken: Monaco.CancellationTokenSource | undefined;
  disposables.push(editor.addAction({
    id: 'glsl-intellisense.jumpToDefinition',
    label: 'Jump to definition in this file',
    keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.DownArrow],
    precondition: 'editorTextFocus',
    async run() {
      const model = editor.getModel();
      const point = captureNavigationPoint();
      if (!model || !point) return;
      keyboardNavigationToken?.dispose(true);
      const token = new monaco.CancellationTokenSource();
      keyboardNavigationToken = token;
      try {
        const result = await run(model, point.selection.getPosition(), 'definition', token.token);
        if (editor.getSelection()?.equalsSelection(point.selection)) {
          if (result?.includeTarget && context.openInclude) await context.openInclude(result.includeTarget.name, result.includeTarget.line, result.includeTarget.column);
          else if (result?.definition) navigateToDefinition(model.getPositionAt(result.definition.start));
        }
      } finally {
        if (keyboardNavigationToken === token) keyboardNavigationToken = undefined;
        token.dispose();
      }
    },
  }));
  disposables.push(editor.addAction({
    id: 'glsl-intellisense.previousDefinitionLocation',
    label: 'Return to previous caret location',
    keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.UpArrow, ...(/Macintosh|Mac OS X/.test(navigator.userAgent) ? [monaco.KeyMod.WinCtrl | monaco.KeyCode.UpArrow] : [])],
    precondition: 'editorTextFocus',
    run() {
      keyboardNavigationToken?.dispose(true);
      pendingNavigation = undefined;
      const model = editor.getModel();
      const history = model && navigationHistory.get(model);
      const point = history?.pop();
      if (!model || !point) return;
      navigating = true;
      try {
        editor.setScrollPosition({ scrollTop: point.scrollTop, scrollLeft: point.scrollLeft });
        const anchor = model.validatePosition(point.selection.getSelectionStart());
        const position = model.validatePosition(point.selection.getPosition());
        editor.setSelection(new monaco.Selection(anchor.lineNumber, anchor.column, position.lineNumber, position.column));
      } finally {
        navigating = false;
      }
      editor.revealPositionInCenterIfOutsideViewport(editor.getPosition()!, monaco.editor.ScrollType.Immediate);
      editor.focus();
    },
  }));
  disposables.push({ dispose() { keyboardNavigationToken?.dispose(true); } });
  const definitionLinks = editor.createDecorationsCollection();
  let definitionLinksToken: Monaco.CancellationTokenSource | undefined;
  let definitionLinksFrame: number | undefined;
  let definitionModifierHeld = false;
  let definitionCache: { model: Monaco.editor.ITextModel; source: string; clean: string; links: Map<number, boolean> } | undefined;
  const clearDefinitionLinks = () => {
    definitionLinksToken?.dispose(true);
    definitionLinksToken = undefined;
    if (definitionLinksFrame !== undefined) cancelAnimationFrame(definitionLinksFrame);
    definitionLinksFrame = undefined;
    definitionLinks.clear();
  };
  const updateDefinitionLinks = () => {
    clearDefinitionLinks();
    if (!definitionModifierHeld || !editor.getDomNode()?.checkVisibility() || (!editor.hasWidgetFocus() && !editor.getDomNode()?.matches(':hover'))) return;
    definitionLinksFrame = requestAnimationFrame(async () => {
      definitionLinksFrame = undefined;
      const model = editor.getModel();
      if (!model) return;
      const input = snapshot(model);
      if (definitionCache?.model !== model || definitionCache.source !== input.source) definitionCache = { model, source: input.source, clean: maskNonCode(model.getValue()), links: new Map() };
      const cache = definitionCache;
      const version = model.getVersionId();
      const token = new monaco.CancellationTokenSource();
      definitionLinksToken = token;
      const source = cache.clean;
      const words = new Map<number, Monaco.Range>();
      for (const visible of editor.getVisibleRanges()) {
        const start = model.getOffsetAt(visible.getStartPosition());
        const end = model.getOffsetAt(visible.getEndPosition());
        for (const match of source.slice(start, end).matchAll(/\b[A-Za-z_]\w*\b/g)) {
          const offset = start + match.index;
          const position = model.getPositionAt(offset);
          words.set(offset, new monaco.Range(position.lineNumber, position.column, position.lineNumber, position.column + match[0].length));
        }
      }
      const links: Monaco.editor.IModelDeltaDecoration[] = [];
      const missing: [number, Monaco.Range][] = [];
      for (const [offset, range] of words) {
        if (!cache.links.has(offset)) missing.push([offset, range]);
        else if (cache.links.get(offset)) links.push({ range, options: { inlineClassName: 'code-definition-symbol-link' } });
      }
      definitionLinks.set(links);
      if (missing.length) {
        const results = await request(input.source, missing.map(([offset]) => input.offset(offset)), 'definitions', token.token);
        if (token.token.isCancellationRequested || model.isDisposed() || model.getVersionId() !== version || editor.getModel() !== model || snapshot(model).source !== input.source) return;
        if (!Array.isArray(results) || results.length !== missing.length) return;
        for (let i = 0; i < missing.length; i++) {
          const [offset, range] = missing[i];
          const definition = results[i]?.definition;
          const include = definition && input.includeDefinition(definition.start);
          const start = definition && (input.original(definition.start) ?? include?.start);
          const end = definition && (input.original(definition.end) ?? include?.end);
          const linked = start !== undefined && end !== undefined && !(offset >= start && offset <= end);
          cache.links.set(offset, linked);
          if (linked) links.push({ range, options: { inlineClassName: 'code-definition-symbol-link' } });
        }
      }
      if (!token.token.isCancellationRequested && definitionModifierHeld && definitionLinksToken === token && snapshot(model).source === input.source) {
        definitionLinks.set(links);
      }
    });
  };
  const syncDefinitionModifier = (event: KeyboardEvent | MouseEvent) => {
    const held = /Macintosh|Mac OS X/.test(navigator.userAgent) ? event.metaKey : event.ctrlKey;
    if (held === definitionModifierHeld) {
      if (held && !definitionLinksToken && definitionLinksFrame === undefined) updateDefinitionLinks();
      return;
    }
    definitionModifierHeld = held;
    updateDefinitionLinks();
  };
  const releaseDefinitionModifier = () => {
    definitionModifierHeld = false;
    clearDefinitionLinks();
  };
  window.addEventListener('keydown', syncDefinitionModifier);
  window.addEventListener('keyup', syncDefinitionModifier);
  window.addEventListener('blur', releaseDefinitionModifier);
  disposables.push(editor.onMouseMove(event => syncDefinitionModifier(event.event.browserEvent)));
  disposables.push(editor.onDidScrollChange(updateDefinitionLinks));
  disposables.push(editor.onDidLayoutChange(updateDefinitionLinks));
  disposables.push(editor.onDidFocusEditorText(updateDefinitionLinks));
  disposables.push(editor.onDidChangeModelContent(updateDefinitionLinks));
  disposables.push(editor.onDidChangeModel(updateDefinitionLinks));
  disposables.push({ dispose() {
    window.removeEventListener('keydown', syncDefinitionModifier);
    window.removeEventListener('keyup', syncDefinitionModifier);
    window.removeEventListener('blur', releaseDefinitionModifier);
    releaseDefinitionModifier();
  } });
  const markdown = (value: any) => {
    const text = typeof value === 'string' ? value : value?.value;
    return text ? { value: text.replace(/\[Open documentation\]\(command:[^)]+\)/g, '') } : undefined;
  };
  let completionRevision = 0;
  let completionRetryFrame: number | undefined;
  disposables.push(editor.onKeyDown(event => {
    if (event.keyCode !== monaco.KeyCode.Escape) return;
    completionRevision++;
    suggestionController?.cancelSuggestWidget();
    if (completionRetryFrame !== undefined) cancelAnimationFrame(completionRetryFrame);
    completionRetryFrame = undefined;
  }));
  disposables.push(monaco.languages.registerCompletionItemProvider('glsl', {
    triggerCharacters: ['.'],
    async provideCompletionItems(model, position, _context, token) {
      const revision = ++completionRevision;
      const version = model.getVersionId();
      const initialWord = model.getWordUntilPosition(position);
      const items = await run(model, position, 'completion', token);
      if (!items && !token.isCancellationRequested && !model.isDisposed() && model.getVersionId() !== version && editor.getModel() === model && revision === completionRevision) {
        if (completionRetryFrame !== undefined) cancelAnimationFrame(completionRetryFrame);
        completionRetryFrame = requestAnimationFrame(() => {
          completionRetryFrame = undefined;
          const cursor = editor.getPosition();
          if (revision !== completionRevision || model.isDisposed() || editor.getModel() !== model || !editor.hasTextFocus() || !cursor || cursor.lineNumber !== position.lineNumber) return;
          const word = model.getWordUntilPosition(cursor);
          if (word.word && word.startColumn === initialWord.startColumn) suggestionController?.triggerSuggest(undefined, true);
        });
      }
      const extensionDirective = /^[\t ]*#\s*extension\b/.test(model.getLineContent(position.lineNumber).slice(0, position.column - 1));
      const filtered = (items ?? []).filter((item: any) => {
        if (context.trimSuggestionsExtensionMacros !== false && !extensionDirective && item.kind === 11 && /^GL_[A-Z0-9]+_/.test(item.label)) return false;
        if (context.trimSuggestionsBuiltinLimits !== false && item.kind === 5 && /^gl_(?:Max|Min)[A-Z]/.test(item.label)) return false;
        return true;
      });
      const word = model.getWordUntilPosition(position);
      const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
      const kinds: Record<number, Monaco.languages.CompletionItemKind> = { 2: monaco.languages.CompletionItemKind.Function, 3: monaco.languages.CompletionItemKind.Constructor, 5: monaco.languages.CompletionItemKind.Variable, 6: monaco.languages.CompletionItemKind.Class, 9: monaco.languages.CompletionItemKind.Field, 13: monaco.languages.CompletionItemKind.Keyword, 21: monaco.languages.CompletionItemKind.Struct };
      const ranked = filtered.flatMap((item: any) => {
        if (item.kind === 9) return [item];
        const score = word.word ? fuzzyScoreGracefulAggressive(word.word, word.word.toLowerCase(), 0, item.label, item.label.toLowerCase(), 0, { firstMatchCanBeWeak: !editor.getOption(monaco.editor.EditorOption.suggest).matchOnWordStartOnly, boostFullMatch: true }) : [0];
        if (!score) return [];
        return [{ ...item, sortText: `${item.sortText?.slice(0, 2) ?? '4:'}${String(10000 - score[0]).padStart(5, '0')}:${item.label}`, filterText: word.word }];
      });
      return { incomplete: ranked.some((item: any) => item.kind !== 9), suggestions: ranked.map((item: any) => {
        const documentation = markdown(item.documentation);
        if (documentation && context.showOriginOnPopup !== false && item.source) documentation.value += '\n\nSource: ' + item.source;
        return { label: item.origin ? { label: item.label, description: item.detail } : item.label, kind: kinds[item.kind] ?? monaco.languages.CompletionItemKind.Value, insertText: item.insertText ?? item.label, detail: item.origin && documentation ? undefined : item.detail, documentation, filterText: item.filterText, sortText: item.sortText, range };
      }) };
    },
  }));
  disposables.push(monaco.languages.registerSignatureHelpProvider('glsl', {
    signatureHelpTriggerCharacters: ['(', ','],
    signatureHelpRetriggerCharacters: [',', ')'],
    async provideSignatureHelp(model, position, token) {
      const value = await run(model, position, 'signature', token);
      if (!value?.signatures?.length) return null;
      return { value: { signatures: value.signatures.map((s: any) => ({ label: s.label, documentation: markdown(s.documentation), parameters: s.parameters.map((p: any) => ({ label: p.label, documentation: markdown(p.documentation) })) })), activeSignature: value.activeSignature ?? 0, activeParameter: Math.max(0, value.activeParameter ?? 0) }, dispose() {} };
    },
  }));
  const provideExplanation = async (model: Monaco.editor.ITextModel, position: Monaco.Position, token: Monaco.CancellationToken, floatingPopup = false, tracking = dockDefinition, highlightDefinition = false) => {
      const result = await run(model, position, 'hover', token);
      if (model.isDisposed() || token.isCancellationRequested || editor.getModel() !== model) return null;
      const offset = model.getOffsetAt(position);
      const folded = model.getLineDecorations(position.lineNumber)?.some(decoration => decoration.options.inlineClassName === 'code-folding-declaration');
      if (floatingPopup && !folded && result?.definition && offset >= result.definition.start && offset <= result.definition.end) {
        tracking.clear();
        return null;
      }
      const contents = markdown(result?.contents);
      if (contents) {
        const signature = contents.value.match(/```[^\n]*\n[\s\S]*?```/);
        if (signature) {
          const explanation = contents.value.replace(signature[0], '').trim();
          const declaration = signature[0].replace(/;(?=[\t ]*(?:\r?\n|$))/g, '');
          contents.value = declaration + (explanation ? '\n\n' + explanation : '');
        }
      }
      if (contents && result.definition) {
        const start = model.getPositionAt(result.definition.start);
        const end = model.getPositionAt(result.definition.end);
        const label = contents.value.split('\n')[1];
        if (!tracking.definition || tracking.definition.label !== label || tracking.definition.model !== model || tracking.definition.version !== model.getVersionId()) tracking.clear();
        const range = new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column);
        tracking.definition = { model, version: model.getVersionId(), range, label, highlight: highlightDefinition && !range.containsPosition(position) };
      } else if (editor.getModel() === model && !token.isCancellationRequested) tracking.clear();
      if (contents && context.showOriginOnPopup !== false && result.origin) {
        const source = result.definition ? `This file (Line ${model.getPositionAt(result.definition.start).lineNumber})` : result.origin;
        contents.value += '\n\nSource: ' + source;
      }
      return contents ? { contents: [contents] } : null;
  };
  const updateDock = () => {
    clearDock();
    dockDefinition.clear();
    if (timer !== undefined) clearTimeout(timer);
    if (!docked || !explain) return;
    timer = setTimeout(async () => {
      const model = editor.getModel();
      const position = editor.getPosition();
      if (!model || !position) return;
      const id = revision;
      const token = new monaco.CancellationTokenSource();
      dockToken = token;
      const result = await provideExplanation(model, position, token.token);
      if (id !== revision || token.token.isCancellationRequested || !result) return;
      rendered = renderMarkdown(result.contents[0], {
        codeBlockRenderer: async (language: string, value: string) => {
          const code = document.createElement('div');
          code.className = 'monaco-tokenized-source';
          code.innerHTML = await monaco.editor.colorize(value, language || 'glsl', {});
          return code;
        },
      });
      dock.append(rendered.element);
    }, 100);
  };
  toggle.addEventListener('change', () => {
    explain = toggle.checked;
    localStorage.setItem('explain_code', explain ? '1' : '0');
    dock.hidden = !explain;
    resizeHandle.hidden = dock.hidden;
    if (!dock.hidden && docked && Number.isFinite(dockHeight)) applyDockHeight(dockHeight);
    updateDock();
    if (!explain) clearFloatingPopups();
    else updateCaretPopups();
    updateCaretHighlight();
  });
  if (docked) {
    disposables.push(editor.onDidChangeCursorPosition(updateDock));
    disposables.push(editor.onDidChangeModelContent(updateDock));
    disposables.push(editor.onDidChangeModel(updateDock));
    updateDock();
  }
  const showFloatingPopup = async (key: string, position: Monaco.Position | null) => {
    const model = editor.getModel();
    const previous = floatingPopups.get(key);
    if (previous && explain && model === previous.model && model?.getVersionId() === previous.version && position?.equals(previous.position)) return;
    removeFloatingPopup(key);
    if (!explain || !floating || !model || !position) return;
    const word = model.getWordAtPosition(position);
    if (!word || !/^[A-Za-z_]/.test(word.word)) return;
    const node = document.createElement('div');
    node.className = 'monaco-resizable-hover code-popup-floating code-popup-instance';
    node.dataset.popupTrigger = key;
    const popup = document.createElement('div');
    const id = String(++popupSequence);
    popup.dataset.codePopup = id;
    popup.className = 'monaco-hover code-popup-floating';
    popup.classList.toggle('code-popup-transparent', transparent);
    popup.setAttribute('role', 'tooltip');
    node.append(popup);
    const token = new monaco.CancellationTokenSource();
    const tracking = trackDefinition(`[data-code-popup="${id}"]`, false);
    const entry: FloatingEntry = { position, model, version: model.getVersionId(), node, token, tracking, word: new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn) };
    floatingPopups.set(key, entry);
    const result = await provideExplanation(model, position, token.token, true, tracking, key === 'hover');
    if (floatingPopups.get(key) !== entry || token.token.isCancellationRequested) return;
    if (!result) { removeFloatingPopup(key); return; }
    entry.rendered = renderMarkdown(result.contents[0], {
      codeBlockRenderer: async (language: string, value: string) => {
        const code = document.createElement('div');
        code.className = 'monaco-tokenized-source';
        code.innerHTML = await monaco.editor.colorize(value, language || 'glsl', {});
        schedulePopupPosition();
        return code;
      },
    });
    popup.append(entry.rendered.element);
    editor.getDomNode()?.append(node);
    if (key === 'hover') hoveredSymbolHighlight.set([{ range: entry.word, options: { inlineClassName: 'code-popup-hovered-symbol' } }]);
    popupResizeObserver.observe(node);
    positionFloatingPopup();
  };
  const updateCaretPopups = () => {
    const selections = context.floatingPopupStaysOnCaret !== false ? editor.getSelections() ?? [] : [];
    for (const key of floatingPopups.keys()) {
      if (key.startsWith('caret:') && Number(key.slice(6)) >= selections.length) removeFloatingPopup(key);
    }
    selections.forEach((selection, index) => { void showFloatingPopup(`caret:${index}`, selection.getPosition()); });
  };
  if (floating) {
    disposables.push(editor.onDidChangeCursorSelection(updateCaretPopups));
    disposables.push(editor.onDidChangeModelContent(updateCaretPopups));
    if (context.popupOnHover === true) {
      disposables.push(editor.onMouseMove(event => {
        const entry = floatingPopups.get('hover');
        const target = event.event.browserEvent.target;
        if (target instanceof Node && entry?.node.contains(target)) return;
        const pointerPosition = event.target.type === monaco.editor.MouseTargetType.CONTENT_TEXT ? event.target.position : null;
        const model = editor.getModel();
        const position = model ? foldedHoverPosition(model, target, pointerPosition) : pointerPosition;
        if (position && entry?.word.containsPosition(position)) return;
        void showFloatingPopup('hover', position);
      }));
      disposables.push(editor.onMouseLeave(event => {
        const related = event.event.browserEvent.relatedTarget;
        const entry = floatingPopups.get('hover');
        if (!(related instanceof Node && entry?.node.contains(related))) removeFloatingPopup('hover');
      }));
    }
    updateCaretPopups();
  }
  let pointer: MouseEventInit | undefined;
  let pointerRefreshFrame: number | undefined;
  let interactingWithHover = false;
  const rememberPointer = (event: MouseEvent) => {
    if (!event.isTrusted) return;
    pointer = { clientX: event.clientX, clientY: event.clientY, ctrlKey: event.ctrlKey, metaKey: event.metaKey, altKey: event.altKey, shiftKey: event.shiftKey, buttons: event.buttons };
    if (event.type === 'pointerdown') interactingWithHover = event.target instanceof Node && !!floatingPopups.get('hover')?.node.contains(event.target);
    if (event.type === 'pointerup') {
      if (!interactingWithHover) refreshPointer();
      interactingWithHover = false;
    }
  };
  const rememberPointerModifiers = (event: KeyboardEvent) => {
    if (pointer) Object.assign(pointer, { ctrlKey: event.ctrlKey, metaKey: event.metaKey, altKey: event.altKey, shiftKey: event.shiftKey });
  };
  const refreshPointer = () => {
    if (!pointer || pointer.buttons || interactingWithHover || pointerRefreshFrame !== undefined) return;
    const target = document.elementFromPoint(pointer.clientX!, pointer.clientY!);
    if (target && floatingPopups.get('hover')?.node.contains(target)) return;
    removeFloatingPopup('hover');
    pointerRefreshFrame = requestAnimationFrame(() => {
      pointerRefreshFrame = undefined;
      if (!pointer || pointer.buttons || interactingWithHover) return;
      const target = document.elementFromPoint(pointer.clientX!, pointer.clientY!);
      if (target && floatingPopups.get('hover')?.node.contains(target)) return;
      if (target && editor.getDomNode()?.contains(target)) {
        target.dispatchEvent(new PointerEvent('pointermove', { ...pointer, bubbles: true, view: window, pointerType: 'mouse' }));
        target.dispatchEvent(new MouseEvent('mousemove', { ...pointer, bubbles: true, view: window }));
      }
    });
  };
  window.addEventListener('mousemove', rememberPointer, true);
  window.addEventListener('pointermove', rememberPointer, true);
  window.addEventListener('pointerdown', rememberPointer, true);
  window.addEventListener('pointerup', rememberPointer, true);
  window.addEventListener('mousedown', rememberPointer, true);
  window.addEventListener('mouseup', rememberPointer, true);
  window.addEventListener('keydown', rememberPointerModifiers);
  window.addEventListener('keyup', rememberPointerModifiers);
  disposables.push(editor.onDidChangeCursorPosition(refreshPointer));
  disposables.push(editor.onDidScrollChange(refreshPointer));
  disposables.push(editor.onDidLayoutChange(refreshPointer));
  disposables.push({ dispose() {
    if (pointerRefreshFrame !== undefined) cancelAnimationFrame(pointerRefreshFrame);
    window.removeEventListener('mousemove', rememberPointer, true);
    window.removeEventListener('pointermove', rememberPointer, true);
    window.removeEventListener('pointerdown', rememberPointer, true);
    window.removeEventListener('pointerup', rememberPointer, true);
    window.removeEventListener('mousedown', rememberPointer, true);
    window.removeEventListener('mouseup', rememberPointer, true);
    window.removeEventListener('keydown', rememberPointerModifiers);
    window.removeEventListener('keyup', rememberPointerModifiers);
  } });
  disposables.push(editor.onDidChangeModel(stop));
  disposables.push(editor.onDidChangeModelContent(() => {
    dockDefinition.clear();
    removeFloatingPopup('hover');
  }));
  editor.onDidDispose(() => {
    if (completionRetryFrame !== undefined) cancelAnimationFrame(completionRetryFrame);
    resizeObserver.disconnect();
    popupResizeObserver.disconnect();
    if (popupPositionFrame !== undefined) cancelAnimationFrame(popupPositionFrame);
    window.removeEventListener('resize', schedulePopupPosition);
    window.visualViewport?.removeEventListener('resize', schedulePopupPosition);
    window.visualViewport?.removeEventListener('scroll', schedulePopupPosition);
    dockDefinition.dispose();
    stop();
    if (timer !== undefined) clearTimeout(timer);
    dock.remove();
    resizeHandle.remove();
    label.remove();
    control.remove();
    disposables.forEach(d => d.dispose());
  });
}
