import { KEYWORDS, TYPES } from "./editor/glslLanguage";

const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, (character) => ({
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  "\"": "&quot;",
  "'": "&#39;",
}[character] ?? character));

const renderInline = (value: string): string => {
  let html = escapeHtml(value);
  html = html.replace(/`([^`]+)`/g, "<code>$1</code>");
  html = html.replace(/!\[([^\]]*)\]\(([^\s)]+)\)/g, '<img src="$2" alt="$1" loading="lazy">');
  html = html.replace(/\[([^\]]+)\]\(([^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  html = html.replace(/~([^~]+)~/g, "<small>$1</small>");
  return html;
};

const codeKeywords = new Set([...KEYWORDS, "true", "false"]);
const codeTypes = new Set([...TYPES, "KeyboardAction", "MouseAction"]);
const highlightCode = (source: string): string => {
  const tokens = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|^[ \t]*#[^\n]*|\b(?:0[xX][\da-fA-F]+|\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)[uUfF]?|\.\d+(?:[eE][+-]?\d+)?[fF]?|\b[A-Za-z_]\w*\b/gm;
  let html = "";
  let cursor = 0;
  for (const match of source.matchAll(tokens)) {
    const token = match[0];
    const end = match.index! + token.length;
    const kind = token.startsWith("//") || token.startsWith("/*") ? "comment"
      : token.trimStart().startsWith("#") ? "keyword"
      : token.startsWith('"') ? "string"
      : /^(?:\d|\.\d)/.test(token) ? "number"
      : codeKeywords.has(token) ? "keyword"
      : codeTypes.has(token) ? "type"
      : /^\s*\(/.test(source.slice(end)) ? "function"
      : /^[A-Z][A-Z_0-9]*$/.test(token) ? "constant"
      : /^(?:u_|gl_)/.test(token) || token === "vUV" ? "variable" : "";
    html += escapeHtml(source.slice(cursor, match.index));
    html += kind ? `<span class="docs-token-${kind}">${escapeHtml(token)}</span>` : escapeHtml(token);
    cursor = end;
  }
  return html + escapeHtml(source.slice(cursor));
};
const renderCodeBlock = (lines: string[], language: string): string => {
  const source = lines.join("\n");
  const highlighted = ["glsl", "frag", "vert"].includes(language) ? highlightCode(source) : escapeHtml(source);
  return `<pre><code>${highlighted}</code></pre>`;
};

const renderBlocks = (lines: string[]): string => {
  const blocks: string[] = [];
  let paragraph: string[] = [];
  let list: string[] = [];
  let listType = "ul";
  let code: string[] | null = null;
  let codeLanguage = "";
  const flushParagraph = () => {
    if (paragraph.length) blocks.push(`<p>${renderInline(paragraph.join(" "))}</p>`);
    paragraph = [];
  };
  const flushList = () => {
    if (list.length) blocks.push(`<${listType}>${list.map((item) => `<li>${renderInline(item)}</li>`).join("")}</${listType}>`);
    list = [];
  };
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (line.startsWith("```")) {
      flushParagraph();
      flushList();
      if (code) {
        blocks.push(renderCodeBlock(code, codeLanguage));
        code = null;
      } else {
        code = [];
        codeLanguage = line.slice(3).trim().toLowerCase();
      }
    } else if (code) {
      code.push(line);
    } else if (line.trim().startsWith("|") && /^\s*\|\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?\s*$/.test(lines[index + 1] ?? "")) {
      flushParagraph();
      flushList();
      const cells = (row: string) => row.trim().replace(/^\||\|$/g, "").split("|").map(cell => renderInline(cell.trim()));
      const header = cells(line).map(cell => `<th scope="col">${cell}</th>`).join("");
      const rows: string[] = [];
      index++;
      while (lines[index + 1]?.trim().startsWith("|")) {
        rows.push(`<tr>${cells(lines[++index]).map(cell => `<td>${cell}</td>`).join("")}</tr>`);
      }
      blocks.push(`<div class="docs-table"><table><thead><tr>${header}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`);
    } else if (!line.trim()) {
      flushParagraph();
      flushList();
    } else if (line.startsWith("- ") || /^\d+\. /.test(line)) {
      flushParagraph();
      const type = line.startsWith("- ") ? "ul" : "ol";
      if (type !== listType) flushList();
      listType = type;
      list.push(line.replace(/^(?:- |\d+\. )/, ""));
    } else if (/^#{1,6} /.test(line)) {
      flushParagraph();
      flushList();
      const heading = line.match(/^(#{1,6}) (.+)$/);
      if (heading) blocks.push(`<h${heading[1].length}>${renderInline(heading[2])}</h${heading[1].length}>`);
    } else {
      flushList();
      paragraph.push(line);
    }
  }
  flushParagraph();
  flushList();
  if (code) blocks.push(renderCodeBlock(code, codeLanguage));
  return blocks.join("");
};

export const renderDocsMarkdown = (markdown: string): string => renderBlocks(markdown.replace(/\r\n/g, "\n").split("\n"));
