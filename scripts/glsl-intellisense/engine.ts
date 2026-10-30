import { GlslEditor } from 'upstream/core/glsl-editor';
import { GlslCompletionProvider } from 'upstream/providers/glsl-completion-provider';
import { GlslSignatureHelpProvider } from 'upstream/providers/glsl-signature-help-provider';
import { GlslHoverProvider } from 'upstream/providers/glsl-hover-provider';
import { Position, Uri } from './vscode';

const uri = Uri.file('/prototype.frag');
let version = 0;
const completion = new GlslCompletionProvider();
const signature = new GlslSignatureHelpProvider();
const hover = new GlslHoverProvider();
export function query(source: string, offset: number, kind: string) {
  let continued = false;
  source = source.split('\n').map(line => {
    const masked = continued;
    continued = (continued || /^[\t ]*#/.test(line)) && /\\\r?$/.test(line);
    return masked ? line.replace(/[^\r]/g, ' ') : line;
  }).join('\n');
  if (kind === 'signature') {
    const clean = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|^[\t ]*#[^\r\n]*/gm, ' ');
    let depth = 0;
    for (const character of clean) {
      if (character === '(') depth++;
      else if (character === ')') depth = Math.max(0, depth - 1);
    }
    if (depth) source = source.slice(0, offset) + ')'.repeat(Math.min(depth, 16)) + source.slice(offset);
  }
  const lines = source.split('\n');
  const starts = [0];
  for (let i = 0; i < source.length; i++) if (source[i] === '\n') starts.push(i + 1);
  const positionAt = (n: number) => { n = Math.max(0, Math.min(n, source.length)); let line = 0; while (line + 1 < starts.length && starts[line + 1] <= n) line++; return new Position(line, n - starts[line]); };
  const offsetAt = (p: Position) => (starts[p.line] ?? source.length) + p.character;
  const doc = { uri, version: ++version, lineCount: lines.length, isClosed: false, positionAt, offsetAt, getText: (range?: any) => range ? source.slice(offsetAt(range.start), offsetAt(range.end)) : source };
  const pos = positionAt(offset);
  if (kind === 'completion') {
    const items = completion.provideCompletionItems(doc as any, pos as any, null, { triggerKind: 0 } as any) as any[];
    const di = GlslEditor.getDocumentInfo(uri as any);
    return items.map((item: any) => {
      const name = typeof item.label === 'string' ? item.label : item.label.label;
      let scope = di.getScopeAt(pos as any);
      let declarations: any[] = [];
      while (scope) { declarations.push(...scope.functions.flatMap((f: any) => [...f.definitions, ...f.prototypes]).filter((f: any) => f.name === name)); scope = scope.parent; }
      if (!declarations.length) declarations = di.builtin.functions.map((f: any) => f.getDeclaration()).filter((f: any) => f.name === name);
      return { ...item, label: name, detail: declarations.length ? declarations[0].toString() : typeof item.label === 'string' ? undefined : item.label.description, documentation: item.documentation?.value };
    });
  }
  if (kind === 'signature') return signature.provideSignatureHelp(doc as any, pos as any, null, {} as any);
  GlslEditor.processElements(doc as any);
  const di = GlslEditor.getDocumentInfo(uri as any);
  const variable = di.getVariableDeclarationAt(pos as any) ?? di.getVariableUsageAt(pos as any)?.declaration;
  const td = di.getTypeDeclarationAt(pos as any) ?? di.getTypeUsageAt(pos as any)?.declaration ?? di.getVariableUsageAt(pos as any)?.declaration?.type?.declaration ?? variable?.type?.declaration;
  const definition = variable?.nameInterval ? { start: variable.nameInterval.startIndex, end: variable.nameInterval.stopIndex, name: variable.name } : undefined;
  if (td?.members.length) return { contents: { value: '```glsl\n' + td.toStringDocumentation().replace(/^\t/gm, '') + '\n```' }, definition };
  if (variable && !variable.builtin) return { contents: { value: '```glsl\n' + variable.toStringDocumentation().trim() + '\n```' }, definition };
  return hover.provideHover(doc as any, pos as any, null);
}
