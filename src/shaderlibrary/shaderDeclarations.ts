const sourceTokens = /\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\r\n]*|"(?:\\[^\r\n]|[^"\\\r\n])*"?/g;

export function scanShaderComments(source: string) {
  const lineComments = new Map<number, string>();
  const code = source.replace(sourceTokens, (token: string, offset: number) => {
    if (token.startsWith('"')) return token;
    if (token.startsWith("//")) lineComments.set(offset, token);
    return token.replace(/[^\r\n]/g, " ");
  });
  return { code, lineComments };
}

export function scanUniformDeclarations(
  source: string,
  { code, lineComments } = scanShaderComments(source),
) {
  const declarations = /\b(uniform\s+(?:(?:lowp|mediump|highp)\s+)?([A-Za-z_]\w*)\s+)([A-Za-z_]\w*)(\s*\[[^\]\r\n]*\])?\s*;/g;
  const masked = code
    .replace(/"(?:\\[^\r\n]|[^"\\\r\n])*"?/g, token => " ".repeat(token.length))
    .replace(/^[\t ]*#(?:[^\r\n\\]|\\[^\r\n]|\\\r?\n)*/gm, token => token.replace(/[^\r\n]/g, " "));

  return Array.from(masked.matchAll(declarations), match => {
    const [declaration, prefix, type, name, array] = match;
    const start = match.index;
    const end = start + declaration.length;
    const nameEnd = start + prefix.length + name.length;
    const lineEnd = source.indexOf("\n", end);
    const endOfLine = lineEnd === -1 ? source.length : lineEnd;
    const commentStart = end + (source.slice(end, endOfLine).match(/^[\t ]*/)?.[0].length ?? 0);
    const comment = lineComments.get(commentStart);
    return { name, type, start, end, nameEnd, endOfLine, commentStart, comment, array: array !== undefined };
  });
}

export function removeUniformDeclarations(
  source: string,
  declarations: ReturnType<typeof scanUniformDeclarations>,
): string {
  const ranges = declarations.map(({ start, end, endOfLine, comment }) => {
    const lineStart = start === 0 ? 0 : source.lastIndexOf("\n", start - 1) + 1;
    const removeEnd = comment ? endOfLine : end;
    const wholeLine = !source.slice(lineStart, start).trim() && !source.slice(removeEnd, endOfLine).trim();
    return wholeLine ? [lineStart, endOfLine + 1] : [start, removeEnd];
  });
  for (const [start, end] of ranges.reverse()) {
    source = source.slice(0, start) + source.slice(end);
  }
  return source;
}
