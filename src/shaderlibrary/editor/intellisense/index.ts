import type * as Monaco from 'monaco-editor';

type Context = { popupOnHover?: boolean; scope(): string | null; resolveInclude(name: string): string | undefined };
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
    const result = await request(input.source, input.offset(model.getOffsetAt(position)), kind);
    if (!enabled || token.isCancellationRequested || model.isDisposed() || model.getVersionId() !== version || editor.getModel() !== model || context.scope() !== scope || snapshot(model).source !== input.source) return null;
    if (kind === 'hover' && result?.definition) {
      const start = input.original(result.definition.start);
      const end = input.original(result.definition.end);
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
      const word = model.getWordUntilPosition(position);
      const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
      const kinds: Record<number, Monaco.languages.CompletionItemKind> = { 2: monaco.languages.CompletionItemKind.Function, 3: monaco.languages.CompletionItemKind.Constructor, 5: monaco.languages.CompletionItemKind.Variable, 6: monaco.languages.CompletionItemKind.Class, 9: monaco.languages.CompletionItemKind.Field, 13: monaco.languages.CompletionItemKind.Keyword, 21: monaco.languages.CompletionItemKind.Struct };
      return { suggestions: (items ?? []).map((item: any) => ({ label: item.label, kind: kinds[item.kind] ?? monaco.languages.CompletionItemKind.Value, insertText: item.insertText ?? item.label, detail: item.detail, documentation: markdown(item.documentation), sortText: item.sortText, range })) };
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
