export class Position {
  constructor(public line: number, public character: number) {}
}
export class Range {
  start: Position;
  end: Position;
  constructor(start: Position, end: Position) { this.start = start; this.end = end; }
  contains(p: Position) { return (p.line > this.start.line || p.line === this.start.line && p.character >= this.start.character) && (p.line < this.end.line || p.line === this.end.line && p.character <= this.end.character); }
}
export class Location { constructor(public uri: unknown, public range: Range) {} }
export class Uri {
  scheme = 'file';
  constructor(public path: string) {}
  static parse(path: string) { return new Uri(path); }
  static file(path: string) { return new Uri(path); }
}
export class MarkdownString {
  isTrusted = false;
  constructor(public value = '') {}
  appendText(text: string) { this.value += text; return this; }
  appendMarkdown(text: string) { this.value += text; return this; }
  appendCodeblock(text: string, language = '') { this.value += '\n```' + language + '\n' + text + '\n```\n'; return this; }
}
export class CompletionItem { constructor(public label: unknown, public kind: number) {} }
export const CompletionItemKind = { Text: 0, Method: 1, Function: 2, Constructor: 3, Field: 4, Variable: 5, Class: 6, Interface: 7, Module: 8, Property: 9, Unit: 10, Value: 11, Enum: 12, Keyword: 13, Snippet: 14, Color: 15, File: 16, Reference: 17, Folder: 18, EnumMember: 19, Constant: 20, Struct: 21, Event: 22, Operator: 23, TypeParameter: 24 };
export const CompletionTriggerKind = { Invoke: 0, TriggerCharacter: 1, TriggerForIncompleteCompletions: 2 };
export const FoldingRangeKind = { Comment: 1, Imports: 2, Region: 3 };
export class SignatureHelp {}
export class SignatureInformation { parameters = []; constructor(public label: string, public documentation: unknown) {} }
export class ParameterInformation { constructor(public label: string, public documentation: unknown) {} }
export class Hover { constructor(public contents: unknown) {} }
export const workspace = { getConfiguration: () => ({ get: (key: string) => key === 'codeInjectionSource' ? [] : false }), onDidChangeConfiguration: () => ({ dispose() {} }) };
export const languages = { createDiagnosticCollection: () => ({ set() {}, delete() {}, clear() {} }) };
export const env = {};
export const window = {};
export const ViewColumn = {};
