import { query } from './vendor/engine.js';
import { maskNonCode } from './lexical';

let source: string | undefined;
let clean = '';
let directives: RegExpMatchArray[] = [];
const batches = new Map<number, { source: string; offsets: number[]; results: unknown[] }>();
const definition = (text: string, offset: number) => {
  if (source !== text) {
    source = text;
    clean = maskNonCode(text);
    directives = [...clean.matchAll(/^[\t ]*#\s*(define|undef)\s+([A-Za-z_]\w*)([^\r\n]*(?:\\\r?\n[^\r\n]*)*)/gm)];
  }
  if (!/[A-Za-z_\d]/.test(clean[offset] ?? '')) return null;
  const result = query(text, offset, 'definition');
  if (result?.definition) return result;
  let start = offset;
  while (start > 0 && /\w/.test(clean[start - 1])) start--;
  const name = clean.slice(start).match(/^[A-Za-z_]\w*/)?.[0];
  if (!name) return null;
  const macro = directives.filter(match => match[2] === name && match.index! < offset).pop();
  if (macro?.[1] !== 'define') return null;
  const target = macro.index! + macro[0].indexOf(name, macro[0].indexOf('define') + 6);
  return { definition: { start: target, end: target + name.length - 1, name } };
};

const processBatch = (id: number) => {
  const batch = batches.get(id);
  if (!batch) return;
  try {
    const deadline = performance.now() + 6;
    do {
      batch.results.push(definition(batch.source, batch.offsets[batch.results.length]));
    } while (batch.results.length < batch.offsets.length && performance.now() < deadline);
    if (batch.results.length < batch.offsets.length) setTimeout(() => processBatch(id), 0);
    else {
      batches.delete(id);
      self.postMessage({ id, result: batch.results });
    }
  } catch (error) {
    batches.delete(id);
    self.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
};

self.onmessage = ({ data }) => {
  if (data.kind === 'cancel') {
    batches.delete(data.id);
    return;
  }
  if (data.kind === 'definitions') {
    if (!data.offsets.length) { self.postMessage({ id: data.id, result: [] }); return; }
    batches.set(data.id, { source: data.source, offsets: data.offsets, results: [] });
    setTimeout(() => processBatch(data.id), 0);
    return;
  }
  try {
    self.postMessage({ id: data.id, result: data.kind === 'definition' ? definition(data.source, data.offset) : query(data.source, data.offset, data.kind) });
  } catch (error) {
    self.postMessage({ id: data.id, error: error instanceof Error ? error.message : String(error) });
  }
};
