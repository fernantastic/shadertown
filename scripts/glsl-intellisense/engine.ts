import { GlslEditor } from 'upstream/core/glsl-editor';
import { GlslCompletionProvider } from 'upstream/providers/glsl-completion-provider';
import { GlslSignatureHelpProvider } from 'upstream/providers/glsl-signature-help-provider';
import { GlslHoverProvider } from 'upstream/providers/glsl-hover-provider';
import { Position, Uri } from './vscode';
import { ExpressionProcessor } from 'upstream/processor/expression-processor';
import { AntlrGlslParser, ExpressionContext } from 'upstream/_generated/AntlrGlslParser';

type SignatureProcessor = { ctx: ExpressionContext; addSignatureRegion(name: string, parameters: unknown[]): void };
const expressionProcessor = ExpressionProcessor.prototype as unknown as SignatureProcessor;
const addSignatureRegion = expressionProcessor.addSignatureRegion;
expressionProcessor.addSignatureRegion = function (name, parameters) {
  const call = this.ctx.function_call();
  if (!call.tryGetToken(AntlrGlslParser.LRB, 0) || !call.tryGetToken(AntlrGlslParser.RRB, 0)) return;
  addSignatureRegion.call(this, name, parameters);
};

const uri = Uri.file('/prototype.frag');
let version = 0;
let previousSource: string | undefined;
const completion = new GlslCompletionProvider();
const signature = new GlslSignatureHelpProvider();
const hover = new GlslHoverProvider();
let rawSource: string | undefined;
let normalizedSource = '';
let cachedDocument: ReturnType<typeof createDocument> | undefined;
function createDocument(source: string) {
  const lines = source.split('\n');
  const starts = [0];
  for (let i = 0; i < source.length; i++) if (source[i] === '\n') starts.push(i + 1);
  const positionAt = (n: number) => {
    n = Math.max(0, Math.min(n, source.length));
    let low = 0;
    let high = starts.length;
    while (low + 1 < high) {
      const middle = (low + high) >>> 1;
      if (starts[middle] <= n) low = middle;
      else high = middle;
    }
    return new Position(low, n - starts[low]);
  };
  const offsetAt = (p: Position) => (starts[p.line] ?? source.length) + p.character;
  const doc = { uri, version: ++version, lineCount: lines.length, isClosed: false, positionAt, offsetAt, getText: (range?: any) => range ? source.slice(offsetAt(range.start), offsetAt(range.end)) : source };
  return { lines, doc };
}
function declarationDescription(source: string, offset?: number) {
  if (offset === undefined || offset < 0) return '';
  const lines = source.slice(0, source.lastIndexOf('\n', offset) + 1).split('\n');
  lines.pop();
  const comments: string[] = [];
  while (lines.length && /^\s*\/\//.test(lines[lines.length - 1])) comments.unshift(lines.pop()!.replace(/^\s*\/\/\s?/, '').trim());
  const description = comments.filter(line => !/^[\s/=*_\-]*$/.test(line)).join(' ');
  return description ? '\n\n' + description.replace(/[\\`*_{}\[\]()<>#+.!|~-]/g, '\\$&') : '';
}
export function query(source: string, offset: number, kind: string) {
  if (source !== rawSource) {
    rawSource = source;
    let continued = false;
    normalizedSource = source.split('\n').map(line => {
      const masked = continued;
      continued = (continued || /^[\t ]*#/.test(line)) && /\\\r?$/.test(line);
      return masked ? line.replace(/[^\r]/g, ' ') : line;
    }).join('\n');
  }
  source = normalizedSource;
  if (kind === 'signature') {
    const clean = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|^[\t ]*#[^\r\n]*/gm, ' ');
    let depth = 0;
    for (const character of clean) {
      if (character === '(') depth++;
      else if (character === ')') depth = Math.max(0, depth - 1);
    }
    if (depth) source = source.slice(0, offset) + ')'.repeat(Math.min(depth, 16)) + source.slice(offset);
  }
  if (!cachedDocument || source !== previousSource) {
    previousSource = source;
    cachedDocument = createDocument(source);
  }
  const { lines, doc } = cachedDocument;
  const pos = doc.positionAt(offset);
  if (kind === 'completion') {
    const items = completion.provideCompletionItems(doc as any, pos as any, null, { triggerKind: 0 } as any) as any[];
    const di = GlslEditor.getDocumentInfo(uri as any);
    const macros = new Map<string, { start: number; value: string }>();
    const clean = source.slice(0, offset).replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, text => text.replace(/[^\r\n]/g, ' '));
    for (const match of clean.matchAll(/^[\t ]*#\s*(define|undef)\s+([A-Za-z_]\w*)([^\r\n]*)/gm)) {
      if (match[1] === 'undef') macros.delete(match[2]);
      else macros.set(match[2], { start: match.index! + match[0].indexOf(match[2], match[0].indexOf('define') + 6), value: '#define ' + match[2] + match[3] });
    }
    if (!/\.\s*\w*$/.test(source.slice(0, offset)) && !/^[\t ]*#/.test(lines[pos.line])) {
      for (const [name] of macros) if (!items.some(item => (typeof item.label === 'string' ? item.label : item.label.label) === name)) items.push({ label: name, kind: 11 });
    }
    return items.map((item: any) => {
      const name = typeof item.label === 'string' ? item.label : item.label.label;
      let scope = di.getScopeAt(pos as any);
      let declarations: any[] = [];
      let local: any;
      while (scope) {
        declarations.push(...scope.functions.flatMap((f: any) => [...f.definitions, ...f.prototypes]).filter((f: any) => f.name === name));
        local ??= (item.kind === 5 ? scope.variableDeclarations : item.kind === 6 || item.kind === 21 ? scope.typeDeclarations : []).find((value: any) => value.name === name && value.nameInterval?.startIndex < offset);
        scope = scope.parent;
      }
      if (!declarations.length) declarations = di.builtin.functions.map((f: any) => f.getDeclaration()).filter((f: any) => f.name === name);
      const variable = item.kind === 5 && !local ? di.builtin.variables.get(name) : undefined;
      const type = item.kind === 6 || item.kind === 21 ? di.builtin.types.get(name) : undefined;
      const declaration = item.kind === 2 || item.kind === 3 ? declarations[0] : undefined;
      const builtinFunction = declarations[0]?.builtIn;
      const target = local ?? declaration;
      const macro = item.kind === 11 ? macros.get(name) : undefined;
      const origin = item.kind === 9 ? undefined : target && !target.builtin && !target.builtIn ? target.scope?.parent ? 'This function' : 'This file' : macro ? 'This file' : 'GLSL Specification';
      const definitionOffset = macro?.start ?? target?.nameInterval?.startIndex;
      const constant = !!macro || !!local?.type?.qualifiers.some((qualifier: any) => qualifier.name === 'const');
      const code = (value: string) => '```glsl\n' + value.replace(/^\t/gm, '').trim() + '\n```';
      let documentation = variable?.summary?.value ?? item.documentation?.value;
      if (macro) documentation = code(macro.value);
      else if (local) documentation = code(local.toStringDocumentation()) + declarationDescription(source, local.nameInterval?.startIndex);
      else if (type) documentation = code(type.members.length ? type.toStringDocumentation() : name);
      else if (declaration) {
        const summary = builtinFunction ? di.builtin.functionSummaries.get(name)?.summary?.value : undefined;
        documentation = code(declaration.toStringDocumentation()) + (builtinFunction ? summary ? '\n\n' + summary : '' : declarationDescription(source, declaration.nameInterval?.startIndex));
      } else if (documentation && /^\t/.test(documentation)) documentation = code(documentation);
      return { ...item, label: name, detail: declaration ? declaration.toString() : typeof item.label === 'string' ? undefined : item.label.description, documentation, origin, definitionOffset, constant };
    });
  }
  if (kind === 'signature') return signature.provideSignatureHelp(doc as any, pos as any, null, {} as any);
  GlslEditor.processElements(doc as any);
  const di = GlslEditor.getDocumentInfo(uri as any);
  const variable = di.getVariableDeclarationAt(pos as any) ?? di.getVariableUsageAt(pos as any)?.declaration;
  const td = di.getTypeDeclarationAt(pos as any) ?? di.getTypeUsageAt(pos as any)?.declaration ?? di.getVariableUsageAt(pos as any)?.declaration?.type?.declaration ?? variable?.type?.declaration;
  const call = di.getFunctionCallAt(pos as any);
  const fn = di.getFunctionDefinitionAt(pos as any) ?? di.getFunctionPrototypeAt(pos as any) ?? call?.logicalFunction?.definitions[0] ?? call?.logicalFunction?.getDeclaration();
  const target = variable ?? fn ?? td;
  const owner = (scope: any) => {
    while (scope) {
      const enclosing = di.getRootScope().functionDefinitions.find((f: any) => f.functionScope === scope);
      if (enclosing) return enclosing;
      scope = scope.parent;
    }
    return undefined;
  };
  const enclosing = owner(target?.scope);
  const origin = target?.builtin || target?.builtIn ? 'GLSL Specification' : enclosing && enclosing === owner(di.getScopeAt(pos as any)) ? 'This function' : 'This file';
  const definition = target?.nameInterval ? { start: target.nameInterval.startIndex, end: target.nameInterval.stopIndex, name: target.name } : undefined;
  if (kind === 'definition') return definition && !target?.builtin && !target?.builtIn ? { definition } : null;
  if (td?.members.length) return { contents: { value: '```glsl\n' + td.toStringDocumentation().replace(/^\t/gm, '') + '\n```' + declarationDescription(source, variable?.nameInterval?.startIndex) }, definition, origin };
  if (variable && !variable.builtin) return { contents: { value: '```glsl\n' + variable.toStringDocumentation().trim() + '\n```' + declarationDescription(source, variable.nameInterval?.startIndex) }, definition, origin };
  if (fn && !fn.builtIn) return { contents: { value: '```glsl\n' + fn.toStringDocumentation().trim() + '\n```' + declarationDescription(source, fn.nameInterval?.startIndex) }, definition, origin };
  const result = hover.provideHover(doc as any, pos as any, null);
  return result ? { ...result, origin } : null;
}
