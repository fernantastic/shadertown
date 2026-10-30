import type * as Monaco from 'monaco-editor';
import { fuzzyScoreGracefulAggressive } from 'monaco-editor/esm/vs/base/common/filters.js';

type Context = { popupOnHover?: boolean; showOriginOnPopup?: boolean; trimSuggestionsExtensionMacros?: boolean; trimSuggestionsBuiltinLimits?: boolean; scope(): string | null; resolveInclude(name: string): string | undefined };
type Pending = { resolve(value: any): void; timer: ReturnType<typeof setTimeout> };

export async function loadExperimentalIntellisense() {
  await Promise.all([
    import('monaco-editor/esm/vs/editor/contrib/suggest/browser/suggestController.js'),
    import('monaco-editor/esm/vs/editor/contrib/parameterHints/browser/parameterHints.js'),
  ]);
}

export function setupExperimentalIntellisense(monaco: typeof Monaco, editor: Monaco.editor.IStandaloneCodeEditor, context: Context) {
  let enabled = localStorage.getItem('code_suggestions') !== '0';
  const control = document.createElement('label');
  control.id = 'code-suggestions';
  control.title = 'Enable code completion, parameter hints, and symbol popups';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.id = 'code-suggestions-input';
  input.checked = enabled;
  const text = document.createElement('small');
  text.textContent = 'code suggestions';
  control.append(input, text);
  document.getElementById('code-compile')?.after(control);
  const disposables: Monaco.IDisposable[] = [];
  const suggestionWidget = editor.getContribution<Monaco.editor.IEditorContribution & { widget?: { value: { _setDetailsVisible(value: boolean): void } } }>('editor.contrib.suggestController')?.widget?.value;
  suggestionWidget?._setDetailsVisible(true);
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
    editor.setPosition(position);
    editor.revealPositionInCenterIfOutsideViewport(position);
    editor.focus();
    editor.getContribution<Monaco.editor.IEditorContribution & { hideContentHover(): void }>('editor.contrib.contentHover')?.hideContentHover();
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
    const popup = [...document.querySelectorAll<HTMLElement>('.monaco-hover')].find(node => node.checkVisibility() && node.textContent?.replace(/\u00a0/g, ' ').includes(definition!.label));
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
  const pending = new Map<number, Pending>();
  let worker: Worker | undefined;
  let sequence = 0;
  const stop = () => {
    clearDefinition();
    worker?.terminate();
    worker = undefined;
    for (const request of pending.values()) { clearTimeout(request.timer); request.resolve(null); }
    pending.clear();
  };
  const syncEnabled = () => {
    editor.updateOptions({
      fixedOverflowWidgets: true,
      hover: { enabled: enabled && context.popupOnHover === true, delay: 0 },
      quickSuggestions: enabled ? { other: true, comments: false, strings: false } : false,
      suggestOnTriggerCharacters: enabled,
      parameterHints: { enabled },
      wordBasedSuggestions: enabled ? 'currentDocument' : 'off',
      suggestSelection: 'first',
    });
    if (!enabled) {
      stop();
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
  const request = (source: string, offset: number, kind: string) => new Promise<any>(resolve => {
    if (!worker) {
      worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }) => {
        if (data.error) console.warn('Experimental GLSL IntelliSense:', data.error);
        const entry = pending.get(data.id);
        if (!entry) return;
        clearTimeout(entry.timer);
        pending.delete(data.id);
        entry.resolve(data.result ?? null);
      };
      worker.onerror = event => { console.warn('Experimental GLSL IntelliSense worker:', event.message); stop(); };
    }
    const id = ++sequence;
    pending.set(id, { resolve, timer: setTimeout(stop, 5000) });
    worker.postMessage({ id, source, offset, kind });
  });
  const snapshot = (model: Monaco.editor.ITextModel) => {
    const root = model.getValue();
    const scope = context.scope();
    const read = (name: string) => {
      const live = monaco.editor.getModels().find(candidate => candidate.uri.scheme === 'shaderlibrary' && candidate.uri.path.split('/').pop() === name && (!scope || candidate.uri.path.includes(`/${scope}/`)));
      return live?.getValue() ?? context.resolveInclude(name);
    };
    const expanded = new Set<string>();
    const expand = (source: string, depth = 0): string => source.replace(/^[\t ]*#\s*include\s+["<]([^">]+)[">].*$/gm, (_, name) => {
      if (depth >= 16 || expanded.has(name)) return '';
      expanded.add(name);
      const content = read(name);
      return content === undefined ? '' : expand(content, depth + 1);
    });
    const prefix = expand(read('common.frag') ?? '#version 300 es');
    expanded.add('common.frag');
    const segments: { start: number; end: number; original: number }[] = [];
    let source = prefix + '\n';
    let original = 0;
    for (const line of root.split(/(?<=\n)/)) {
      const match = line.match(/^[\t ]*#\s*include\s+["<]([^">]+)[">]/);
      if (match) source += expand(`#include "${match[1]}"`) + '\n';
      else { segments.push({ start: source.length, end: source.length + line.length, original }); source += line; }
      original += line.length;
    }
    return {
      source,
      offset: (n: number) => { const segment = segments.find(s => n >= s.original && n <= s.original + s.end - s.start); return segment ? segment.start + n - segment.original : source.length; },
      original: (n: number) => { const segment = segments.find(s => n >= s.start && n <= s.end); return segment ? segment.original + n - segment.start : undefined; },
    };
  };
  const run = async (model: Monaco.editor.ITextModel, position: Monaco.Position, kind: string, token: Monaco.CancellationToken) => {
    if (!enabled || editor.getModel() !== model || token.isCancellationRequested) return null;
    const version = model.getVersionId();
    const scope = context.scope();
    const input = snapshot(model);
    let result = await request(input.source, input.offset(model.getOffsetAt(position)), kind);
    if (kind === 'hover' && !result) {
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
    if (!enabled || token.isCancellationRequested || model.isDisposed() || model.getVersionId() !== version || editor.getModel() !== model || context.scope() !== scope || snapshot(model).source !== input.source) return null;
    if (kind === 'completion' && result) {
      result = result.map((item: any) => {
        if (item.kind === 9) return item;
        const included = item.definitionOffset !== undefined && input.original(item.definitionOffset) === undefined;
        const origin = included && item.origin !== 'GLSL Specification' ? 'Added by this app' : item.origin;
        const priority = origin === 'This function' ? 0 : origin === 'This file' ? 1 : origin === 'Added by this app' ? item.constant ? 3 : 2 : 4;
        return { ...item, origin, sortText: `${priority}:${item.label}` };
      });
    }
    if (kind === 'hover' && result?.definition) {
      const start = input.original(result.definition.start);
      const end = input.original(result.definition.end);
      if (start === undefined && result.origin === 'This file') result.origin = 'Added by this app';
      result.definition = start !== undefined && end !== undefined ? { start, end, name: result.definition.name } : undefined;
    }
    return result;
  };
  const markdown = (value: any) => {
    const text = typeof value === 'string' ? value : value?.value;
    return text ? { value: text.replace(/\[Open documentation\]\(command:[^)]+\)/g, '') } : undefined;
  };
  disposables.push(monaco.languages.registerCompletionItemProvider('glsl', {
    triggerCharacters: ['.'],
    async provideCompletionItems(model, position, _context, token) {
      const items = await run(model, position, 'completion', token);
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
        if (documentation && context.showOriginOnPopup !== false && item.origin) documentation.value = item.origin + '\n\n' + documentation.value;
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
  disposables.push(monaco.languages.registerHoverProvider('glsl', {
    async provideHover(model, position, token) {
      const result = await run(model, position, 'hover', token);
      const offset = model.getOffsetAt(position);
      if (result?.definition && offset >= result.definition.start && offset <= result.definition.end) {
        clearDefinition();
        return null;
      }
      const contents = markdown(result?.contents);
      if (contents && result.definition) {
        const start = model.getPositionAt(result.definition.start);
        const end = model.getPositionAt(result.definition.end);
        const line = `${start.lineNumber} | `;
        contents.value = contents.value.replace('```glsl\n', '```glsl\n' + line);
        const label = contents.value.split('\n')[1];
        if (!definition || definition.label !== label || definition.model !== model || definition.version !== model.getVersionId()) clearDefinition();
        const range = new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column);
        definition = { model, version: model.getVersionId(), range, label, highlight: !range.containsPosition(position) };
        if (inspectionFrame === undefined) inspectionFrame = requestAnimationFrame(syncDefinition);
      } else if (editor.getModel() === model && !token.isCancellationRequested) clearDefinition();
      if (contents && context.showOriginOnPopup !== false && result.origin) contents.value = result.origin + '\n\n' + contents.value;
      return contents ? { contents: [contents] } : null;
    },
  }));
  disposables.push(editor.onMouseDown(event => {
    if (!enabled) return;
    if (event.target.type === monaco.editor.MouseTargetType.CONTENT_TEXT && event.target.position) {
      const word = editor.getModel()?.getWordAtPosition(event.target.position)?.word;
      if (word && /^[A-Za-z_]/.test(word)) setTimeout(() => {
        if (enabled && !editor.getModel()?.isDisposed()) editor.trigger('glsl-intellisense', 'editor.action.showHover', { focus: 'noAutoFocus' });
      }, 0);
    }
  }));
  disposables.push(editor.onDidChangeModel(stop));
  disposables.push(editor.onDidChangeModelContent(clearDefinition));
  editor.onDidDispose(() => {
    observer.disconnect();
    if (inspectionFrame !== undefined) cancelAnimationFrame(inspectionFrame);
    stop();
    control.remove();
    disposables.forEach(d => d.dispose());
  });
}
