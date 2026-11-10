import type * as Monaco from "monaco-editor";
﻿import { maskNonCode } from "./intellisense/lexical";

export type FoldingBlock = {
  start: number;
  open: number;
  close: number;
  end: number;
  startLine: number;
  endLine: number;
  previewStart: number;
  parameters: string;
  closed: boolean;
  markerStart: number;
  markerEnd: number;
};

export function foldingBlocks(source: string): FoldingBlock[] {
  const code = maskNonCode(source);
  const lines = [0];
  for (let i = 0; i < source.length; i++) if (source[i] === "\n") lines.push(i + 1);
  const lineAt = (offset: number) => {
    let lo = 0, hi = lines.length;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1;
      if (lines[mid] <= offset) lo = mid; else hi = mid;
    }
    return lo + 1;
  };
  const result: FoldingBlock[] = [];
  const add = (start: number, open: number, close: number, end: number, previewStart: number, parameters: string) => {
    const marker = /^[ \t]*(?:\/\*[-+]\*\/[ \t]*)*/.exec(source.slice(end))![0];
    result.push({ start, open, close, end, previewStart, parameters, startLine: lineAt(start), endLine: lineAt(end - 1),
      closed: marker.trimEnd().endsWith("/*-*/"), markerStart: end, markerEnd: end + marker.trimEnd().length });
  };
  const stack: { open: number; headerStart: number }[] = [];
  let headerStart = 0;
  for (let i = 0; i < code.length; i++) {
    if (code[i] === "{") {
      stack.push({ open: i, headerStart });
      headerStart = i + 1;
    }
    if (code[i] !== "}") continue;
    headerStart = i + 1;
    if (!stack.length) continue;
    const { open, headerStart: startOffset } = stack.pop()!;
    const before = code.slice(startOffset, open);
    const declaration = /(?:\b(?:[A-Za-z_]\w*[ \t\r\n]+)+[A-Za-z_]\w*\s*\([^{};]*\)|\bstruct\s+[A-Za-z_]\w*|\b(?:if|for|while|switch)\s*\([^{}]*\)|\belse(?:\s+if\s*\([^{}]*\))?|\bdo)\s*$/.exec(before);
    const start = declaration ? startOffset + declaration.index : open;
    const signature = code.slice(start, open).trimEnd();
    const parenthesis = signature.indexOf("(");
    const previewStart = parenthesis < 0 ? start + signature.length : start + parenthesis;
    const parameters = parenthesis < 0 ? "" : source.slice(previewStart, start + signature.length).replace(/\s+/g, " ").replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").replace(/\s*,\s*/g, ", ").replace(/\s*\[\s*/g, "[").replace(/\s*\]/g, "]");
    const end = source[i + 1] === ";" ? i + 2 : i + 1;
    add(start, open, i, end, previewStart, parameters);
  }
  for (const match of source.matchAll(/\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\r\n]*|"(?:\\.|[^"\\])*(?:"|$)/g)) {
    if (match[0].startsWith("/*") && match[0].endsWith("*/") && match[0].includes("\n")) {
      add(match.index, match.index, match.index + match[0].length - 2, match.index + match[0].length, match.index + 2, "");
    }
  }
  return result.sort((a, b) => a.start - b.start || b.end - a.end).filter((block, i, all) =>
    !i || block.startLine !== all[i - 1].startLine);
}

const modelBlocks = new WeakMap<Monaco.editor.ITextModel, { version: number; blocks: FoldingBlock[] }>();

export function modelFoldingBlocks(model: Monaco.editor.ITextModel): FoldingBlock[] {
  const version = model.getVersionId();
  let cached = modelBlocks.get(model);
  if (cached?.version !== version) {
    cached = { version, blocks: foldingBlocks(model.getValue()) };
    modelBlocks.set(model, cached);
  }
  return cached.blocks;
}

export function foldedHoverPosition(model: Monaco.editor.ITextModel, target: EventTarget | null, position: Monaco.Position | null): Monaco.Position | null {
  const preview = target instanceof Element ? target.closest(".code-folding-preview") : null;
  const line = /code-folding-block-(\d+)/.exec(preview?.getAttribute("class") ?? "");
  if (!line) return position;
  const block = modelFoldingBlocks(model).find(block => block.startLine === Number(line[1]));
  if (!block) return position;
  const prefix = model.getValue().slice(block.start, block.previewStart);
  const name = /[A-Za-z_]\w*\s*$/.exec(prefix);
  return name ? model.getPositionAt(block.start + name.index) : position;
}
