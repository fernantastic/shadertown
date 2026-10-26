export type ClearerError = {
  message: string;
  hoverMessage: string;
  suggestion?: string;
  start: number;
  end: number;
  related?: { start: number; end: number };
};

type Token = { text: string; start: number; end: number; scope: number[] };
const typePattern = /^(?:float|int|uint|bool|[biu]?vec[234]|mat[234](?:x[234])?)$/;

export function clearerErrors(source: string, error: string, label: string, context?: {
  resolveInclude(name: string): string | undefined;
  implicitIncludes?: readonly string[];
}): ClearerError[] {
  const uncommented = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, value => value.replace(/[^\r\n]/g, " "));
  const externalSources: string[] = [];
  const visited = new Set<string>();
  const readInclude = (name: string, depth: number): boolean => {
    if (visited.has(name)) return true;
    if (depth > 16) return false;
    const content = context?.resolveInclude(name);
    if (content === undefined) return false;
    visited.add(name);
    const clean = content.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, value => value.replace(/[^\r\n]/g, " "));
    externalSources.push(clean);
    return [...clean.matchAll(/^[\t ]*#\s*include\s+["<]([^">]+)[">]/gm)].every(match => readInclude(match[1], depth + 1));
  };
  if (![...uncommented.matchAll(/^[\t ]*#\s*include\s+["<]([^">]+)[">]/gm)].every(match => readInclude(match[1], 0))) return [];
  if (!(context?.implicitIncludes ?? []).every(name => readInclude(name, 0))) return [];
  const externalFunctions = new Set(externalSources.flatMap(content => [...content.matchAll(/\b[A-Za-z_]\w*\s+([A-Za-z_]\w*)\s*\([^;{}]*\)\s*(?:\{|;)/g)].map(match => match[1])));
  if (/^[\t ]*#\s*(?:if|ifdef|ifndef)\b/m.test(uncommented)) return [];
  const macros = new Set([uncommented, ...externalSources].flatMap(content => [...content.matchAll(/^[\t ]*#\s*(?:define|undef)\s+([A-Za-z_]\w*)/gm)].map(match => match[1])));
  if ([...macros].some(name => typePattern.test(name) || ["void", "in", "out", "inout", "const", "highp", "mediump", "lowp"].includes(name))) return [];
  const masked = uncommented.replace(/^[\t ]*#(?:[^\r\n\\]|\\[^\r\n]|\\\r?\n)*/gm, value => value.replace(/[^\r\n]/g, " "));
  const tokens: Token[] = [];
  const scope: number[] = [];
  let nextScope = 0;
  for (const match of masked.matchAll(/[A-Za-z_]\w*|(?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?[fuU]?|[^\s]/g)) {
    if (match[0] === "}") scope.pop();
    tokens.push({ text: match[0], start: match.index!, end: match.index! + match[0].length, scope: [...scope] });
    if (match[0] === "{") scope.push(++nextScope);
  }
  const lineStarts = [0];
  for (let i = 0; i < source.length; i++) if (source[i] === "\n") lineStarts.push(i + 1);
  const line = (offset: number) => {
    let low = 0;
    let high = lineStarts.length;
    while (low + 1 < high) {
      const middle = (low + high) >>> 1;
      if (lineStarts[middle] <= offset) low = middle;
      else high = middle;
    }
    return low + 1;
  };
  const errors = new Map<number, string>();
  for (const match of error.matchAll(/(?:^|\n)(?:ERROR:\s*)?([^:\s]+):(\d+):\s*([^\n]*)/g)) {
    if (match[1] === label || match[1] === "shader") {
      const n = Number(match[2]);
      errors.set(n, `${errors.get(n) ?? ""} ${match[3]}`);
    }
  }
  const close = (start: number) => {
    let depth = 0;
    for (let i = start; i < tokens.length; i++) {
      if (tokens[i].text === "(") depth++;
      if (tokens[i].text === ")" && --depth === 0) return i;
    }
    return -1;
  };
  const statementEnd = (start: number): number => {
    if (tokens[start]?.text === "{") {
      let depth = 0;
      for (let i = start; i < tokens.length; i++) {
        if (tokens[i].text === "{") depth++;
        if (tokens[i].text === "}" && --depth === 0) return i;
      }
      return -1;
    }
    if (["for", "while", "if", "switch"].includes(tokens[start]?.text) && tokens[start + 1]?.text === "(") {
      const header = close(start + 1);
      if (header < 0) return -1;
      const end = statementEnd(header + 1);
      return end >= 0 && tokens[start].text === "if" && tokens[end + 1]?.text === "else" ? statementEnd(end + 2) : end;
    }
    if (tokens[start]?.text === "do") {
      const body = statementEnd(start + 1);
      const header = body >= 0 && tokens[body + 1]?.text === "while" ? close(body + 2) : -1;
      return header >= 0 && tokens[header + 1]?.text === ";" ? header + 1 : -1;
    }
    let depth = 0;
    for (let i = start; i < tokens.length; i++) {
      const part = tokens[i].text;
      if (part === ";" && depth === 0) return i;
      if (["(", "["].includes(part)) depth++;
      if ([")", "]"].includes(part) && --depth < 0) return -1;
      if (["{", "}"].includes(part) && depth === 0) return -1;
    }
    return -1;
  };
  const split = (start: number, end: number) => {
    const groups: Token[][] = [];
    let group: Token[] = [];
    let depth = 0;
    for (let i = start; i < end; i++) {
      const token = tokens[i];
      if (token.text === "," && depth === 0) { groups.push(group); group = []; continue; }
      group.push(token);
      if (token.text === "(" || token.text === "[") depth++;
      if (token.text === ")" || token.text === "]") depth--;
    }
    if (group.length) groups.push(group);
    return groups;
  };
  const functions = new Map<string, { index: number; params: Token[][] }[]>();
  const declarations = new Set<number>();
  for (let i = 1; i < tokens.length - 1; i++) {
    if (!typePattern.test(tokens[i - 1].text) && tokens[i - 1].text !== "void") continue;
    if (tokens[i + 1].text !== "(") continue;
    const end = close(i + 1);
    if (end < 0 || !["{", ";"].includes(tokens[end + 1]?.text)) continue;
    declarations.add(i);
    const params = split(i + 2, end);
    const list = functions.get(tokens[i].text) ?? [];
    list.push({ index: i, params: params.length === 1 && params[0][0]?.text === "void" ? [] : params });
    functions.set(tokens[i].text, list);
  }
  const qualifiers = new Set(["const", "in", "out", "inout", "highp", "mediump", "lowp", "uniform", "attribute", "varying", "centroid", "flat", "smooth"]);
  const headers: { start: number; end: number; until: number }[] = [];
  for (let i = 0; i < tokens.length - 1; i++) {
    if (!["for", "while", "if"].includes(tokens[i].text) || tokens[i + 1].text !== "(") continue;
    const end = close(i + 1);
    const bodyEnd = end >= 0 ? statementEnd(i) : -1;
    if (bodyEnd >= 0) headers.push({ start: i + 1, end, until: tokens[bodyEnd].end });
  }
  type Binding = { token: Token; type: Token; index: number; standalone: boolean; until?: number; writable: boolean };
  const bindings: Binding[] = [];
  for (let i = 0; i < tokens.length - 2; i++) {
    const type = tokens[i];
    if (!/^[A-Za-z_]\w*$/.test(type.text) || qualifiers.has(type.text) || ["return", "break", "continue", "discard", "precision", "struct", "else", "case"].includes(type.text)) continue;
    if (!/^[A-Za-z_]\w*$/.test(tokens[i + 1].text) || !["=", ";", ",", "["].includes(tokens[i + 2].text)) continue;
    let start = i - 1;
    while (start >= 0 && qualifiers.has(tokens[start].text)) start--;
    const header = headers.filter(header => i > header.start && i < header.end).at(-1);
    let caseLabel = false;
    if (tokens[start]?.text === ":") {
      for (let j = start - 1; j >= 0 && ![";", "{", "}", ":"].includes(tokens[j].text); j--) {
        if (["case", "default"].includes(tokens[j].text)) { caseLabel = true; break; }
      }
    }
    if (start >= 0 && ![";", "{", "}"].includes(tokens[start].text) && !header && !caseLabel) continue;
    let until: number | undefined;
    if (header) until = header.until;
    const writable = !tokens.slice(start + 1, i).some(part => ["const", "uniform", "attribute", "varying"].includes(part.text) || (!type.scope.length && part.text === "in"));
    const group: Binding[] = [];
    let name = i + 1;
    let depth = 0;
    for (let j = name; j < tokens.length; j++) {
      const part = tokens[j].text;
      if (j === name) {
        if (!/^[A-Za-z_]\w*$/.test(part)) break;
        group.push({ token: tokens[j], type, index: j, standalone: false, until, writable });
      }
      if (depth === 0 && (part === ";" || j === header?.end)) {
        if (group.length === 1) group[0].standalone = true;
        bindings.push(...group);
        break;
      }
      if (depth === 0 && part === ",") name = j + 1;
      if (["(", "[", "{"].includes(part)) depth++;
      if ([")", "]", "}"].includes(part) && --depth < 0) break;
    }
  }
  const resolve = (name: string, use: Token) => {
    if (macros.has(name)) return undefined;
    const candidates = bindings.filter(binding => binding.token.text === name && binding.token.start < use.start
      && (binding.until === undefined || use.start < binding.until)
      && binding.token.scope.every((value, index) => use.scope[index] === value));
    for (const signatures of functions.values()) {
      for (const fn of signatures) {
        const end = close(fn.index + 1);
        const body = tokens[end + 2];
        const bodyEnd = tokens[end + 1]?.text === "{" ? statementEnd(end + 1) : -1;
        if (bodyEnd < 0 || use.start <= tokens[end + 1].start || use.start >= tokens[bodyEnd].start || !body?.scope.every((value, index) => use.scope[index] === value)) continue;
        for (const param of fn.params) {
          const parts = param.filter(item => !["const", "in", "out", "inout", "highp", "mediump", "lowp"].includes(item.text));
          if (parts[1]?.text === name && /^[A-Za-z_]\w*$/.test(parts[0].text)) {
            candidates.push({ token: { ...parts[1], scope: body.scope }, type: parts[0], index: tokens.indexOf(parts[1]), standalone: false, writable: !param.some(part => part.text === "const") });
          }
        }
      }
    }
    const candidate = candidates.sort((a, b) => b.token.scope.length - a.token.scope.length || b.token.start - a.token.start)[0];
    return candidate && typePattern.test(candidate.type.text) && tokens[candidate.index + 1]?.text !== "[" ? candidate : undefined;
  };
  const result: ClearerError[] = [];
  const add = (token: Token, message: string, suggestion?: string, related?: Token, hoverMessage = message) => {
    if (result.some(item => item.start === token.start)) return;
    result.push({ start: token.start, end: token.end, message, hoverMessage, suggestion, related });
  };
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const diagnostic = errors.get(line(token.start));
    if (!diagnostic || macros.has(token.text)) continue;
    if (tokens[i + 1]?.text === "(" && !declarations.has(i) && /no matching|overload|argument|out.*inout|l-value/i.test(diagnostic)) {
      if (!diagnostic.includes(`'${token.text}'`) && !diagnostic.includes(`"${token.text}"`)) continue;
      const signatures = functions.get(token.text);
      if (signatures?.length !== 1 || externalFunctions.has(token.text)) continue;
      const fn = signatures[0];
      if (fn.params.some(param => param.some(part => macros.has(part.text)))) continue;
      const end = close(i + 1);
      if (end < 0) continue;
      const args = split(i + 2, end);
      if (args.length !== fn.params.length) {
        const difference = fn.params.length - args.length;
        const count = Math.abs(difference);
        const argument = count === 1 ? "argument" : "arguments";
        const hoverMessage = difference > 0 ? `needs ${count} more ${argument}` : `${count} too many ${argument}`;
        add(token, `Line ${line(token.start)}: ${token.text} expects ${fn.params.length} arguments, but received ${args.length}. Its declaration is on line ${line(tokens[fn.index].start)}.`, `Suggestion: line ${line(token.start)} > Match the arguments to ${source.slice(tokens[fn.index].start, tokens[close(fn.index + 1)].end)}.`, undefined, hoverMessage);
        continue;
      }
      args.forEach((arg, index) => {
        if (!arg.length) return;
        const parameter = fn.params[index].filter(item => !["const", "in", "out", "inout", "highp", "mediump", "lowp"].includes(item.text));
        if (parameter.length !== 2 || !typePattern.test(parameter[0].text)) return;
        const expected = parameter[0].text;
        const output = fn.params[index].some(part => ["out", "inout"].includes(part.text));
        const writableMessage = `Line ${line(arg[0].start)}: ${token.text} needs a writable ${expected} variable for argument ${index + 1} (${parameter[1].text}) because it is an out or inout parameter.`;
        const writableSuggestion = `Suggestion: line ${line(arg[0].start)} > Use a writable ${expected} variable for argument ${index + 1} (${parameter[1].text}).`;
        if (arg.length >= 3 && typePattern.test(arg[0].text) && !macros.has(arg[0].text) && arg[1].text === "(" && tokens[close(tokens.indexOf(arg[1]))] === arg[arg.length - 1]) {
          const actual = arg[0].text;
          if (output) {
            add(arg[0], writableMessage, writableSuggestion, undefined, `needs a writable ${expected} variable`);
            return;
          }
          if (actual === expected || (["int", "uint", "float"].includes(expected) && ["int", "uint", "float"].includes(actual))) return;
          const expression = source.slice(arg[0].start, arg[arg.length - 1].end);
          const values = split(tokens.indexOf(arg[1]) + 1, tokens.indexOf(arg[arg.length - 1]));
          let suggestion = `Suggestion: line ${line(arg[0].start)} > Use a ${expected} value instead of ${expression}.`;
          if (expected === "float" && values.length === 1 && values[0].length === 1 && /^(?:\d+\.\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(values[0][0].text)) {
            suggestion = `Suggestion: line ${line(arg[0].start)} > Change ${expression} to ${values[0][0].text}`;
          }
          add(arg[0], `Line ${line(arg[0].start)}: ${expression} should be ${expected}, but is ${actual}. ${token.text} expects argument ${index + 1} (${parameter[1].text}) to be ${expected}.`, suggestion, undefined, `should be ${expected}`);
          return;
        }
        if (arg.length !== 1) return;
        if (output && /^(?:true|false|(?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?[fuU]?)$/.test(arg[0].text)) {
          add(arg[0], writableMessage, writableSuggestion, undefined, `needs a writable ${expected} variable`);
          return;
        }
        const declaration = resolve(arg[0].text, arg[0]);
        if (output && declaration && !declaration.writable) {
          add(arg[0], writableMessage, writableSuggestion, declaration.type, `needs a writable ${expected} variable`);
          return;
        }
        if (!declaration || declaration.type.text === expected) return;
        if (["int", "uint", "float"].includes(expected) && ["int", "uint", "float"].includes(declaration.type.text)) return;
        const article = /^[aeiou]/.test(expected) ? "an" : "a";
        let suggestion = `Suggestion: line ${line(declaration.token.start)} > Make ${arg[0].text} ${article} ${expected}.`;
        const init = tokens[declaration.index + 2];
        if (!output && declaration.standalone && expected === "float" && tokens[declaration.index + 1]?.text === "=" && /^(?:\d+\.\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(init?.text ?? "") && tokens[declaration.index + 3]?.text === ";") {
          const before = source.slice(declaration.type.start, tokens[declaration.index + 3].end);
          suggestion = `Suggestion: line ${line(declaration.type.start)} > Change ${before} to float ${source.slice(declaration.token.start, tokens[declaration.index + 3].end)}`;
        }
        add(declaration.type, `Line ${line(declaration.token.start)}: ${arg[0].text} should be ${expected}, but is declared as ${declaration.type.text}. ${token.text} expects argument ${index + 1} (${parameter[1].text}) to be ${expected}.`, suggestion, arg[0], `should be ${expected}`);
      });
    }
    if (tokens[i + 1]?.text === "." && /field|swizzle|component|selection/i.test(diagnostic)) {
      const component = tokens[i + 2];
      const declaration = resolve(token.text, token);
      const vector = /^([biu]?)vec([234])$/.exec(declaration?.type.text ?? "");
      if (!vector || !component || !/^[xyzwrgbastpq]{1,4}$/.test(component.text)) continue;
      const alphabets = ["xyzw", "rgba", "stpq"];
      if (alphabets.some(alphabet => [...component.text].every(char => alphabet.slice(0, Number(vector[2])).includes(char)))) continue;
      const mixed = !alphabets.some(alphabet => [...component.text].every(char => alphabet.includes(char)));
      const hoverMessage = mixed
        ? `wrong swizzle, use ${alphabets[0].slice(0, Number(vector[2]))} or ${alphabets[1].slice(0, Number(vector[2]))}`
        : `no .${component.text} on a ${declaration!.type.text}`;
      add(component, `Line ${line(token.start)}: ${token.text} is ${declaration!.type.text} (declared on line ${line(declaration!.token.start)}), so .${component.text} is not a valid component selection.`, `Suggestion: line ${line(token.start)} > Use components from ${alphabets.map(value => value.slice(0, Number(vector[2]))).join(", ")}, keeping to one naming set.`, declaration!.type, hoverMessage);
    }
  }
  const assignment = (index: number) => tokens[index]?.text === "="
    && !["=", "!", "<", ">", "+", "-", "*", "/", "%", "&", "|", "^"].includes(tokens[index - 1]?.text)
    && tokens[index + 1]?.text !== "=";
  const assignmentsPerLine = new Map<number, number>();
  for (let i = 0; i < tokens.length; i++) {
    if (assignment(i)) assignmentsPerLine.set(line(tokens[i].start), (assignmentsPerLine.get(line(tokens[i].start)) ?? 0) + 1);
  }
  for (let i = 1; i < tokens.length - 1; i++) {
    if (!assignment(i)) continue;
    const diagnostic = errors.get(line(tokens[i].start));
    if (!diagnostic || !/['"](?:=|assign)['"]\s*:/.test(diagnostic) || !/dimension mismatch|cannot convert|type mismatch|incompatible.*type/i.test(diagnostic)) continue;
    if (assignmentsPerLine.get(line(tokens[i].start)) !== 1) continue;
    const target = tokens[i - 1];
    if (!/^[A-Za-z_]\w*$/.test(target.text)) continue;
    const destination = resolve(target.text, tokens[i]);
    if (!destination) continue;
    const initializing = destination.index === i - 1;
    if (!destination.writable && initializing) {
      let qualifier = tokens.indexOf(destination.type) - 1;
      let constant = false;
      let readonly = false;
      while (qualifier >= 0 && qualifiers.has(tokens[qualifier].text)) {
        constant ||= tokens[qualifier].text === "const";
        readonly ||= ["uniform", "attribute", "varying", "in"].includes(tokens[qualifier].text);
        qualifier--;
      }
      if (!constant || readonly) continue;
    }
    if (!initializing && (!destination.writable || (i > 1 && ![";", "{", "}"].includes(tokens[i - 2].text)))) continue;
    if (result.some(hint => hint.start === destination.type.start)) continue;
    let end = i + 1;
    let depth = 0;
    for (; end < tokens.length; end++) {
      const part = tokens[end].text;
      if (depth === 0 && [";", ",", ")", "}"].includes(part)) break;
      if (["(", "[", "{"].includes(part)) depth++;
      if ([")", "]", "}"].includes(part) && --depth < 0) break;
    }
    if (end >= tokens.length) continue;
    const expression = tokens.slice(i + 1, end);
    if (!expression.length || expression.some(part => part.text === "=")) continue;
    const sourceToken = expression[0];
    if (macros.has(sourceToken.text)) continue;
    let actual: string | undefined;
    const constructor = expression.length >= 3 && typePattern.test(sourceToken.text) && !macros.has(sourceToken.text)
      && expression[1].text === "(" && tokens[close(i + 2)] === expression[expression.length - 1];
    if (constructor) actual = sourceToken.text;
    else if (expression.length === 1) {
      if (/^(?:\d+\.\d*|\.\d+)(?:[eE][+-]?\d+)?f?$/.test(sourceToken.text)) actual = "float";
      else if (/^\d+(?:[eE][+-]?\d+)f?$/.test(sourceToken.text)) actual = "float";
      else if (/^\d+u$/i.test(sourceToken.text)) actual = "uint";
      else if (/^\d+$/.test(sourceToken.text)) actual = "int";
      else if (["true", "false"].includes(sourceToken.text)) actual = "bool";
      else actual = resolve(sourceToken.text, sourceToken)?.type.text;
    }
    const expected = destination.type.text;
    if (!actual || actual === expected || (["int", "uint", "float"].includes(actual) && ["int", "uint", "float"].includes(expected))) continue;
    const text = source.slice(sourceToken.start, expression[expression.length - 1].end);
    const description = expected === "float" ? "a single float value" : `${/^[aeiou]/.test(expected) ? "an" : "a"} ${expected} value`;
    let suggestion = `Suggestion: line ${line(tokens[i].start)} > Assign ${description} to ${target.text}`;
    if (constructor && /^vec[234]$/.test(actual)) {
      const values = split(i + 3, end - 1);
      if (expected === "float" && values.length === 1 && values[0].length === 1 && /^(?:\d+\.\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(values[0][0].text)) {
        suggestion = `Suggestion: line ${line(tokens[i].start)} > Change ${text} to ${values[0][0].text}`;
      }
    }
    add(sourceToken, `Line ${line(tokens[i].start)}: ${target.text} is declared as ${expected}, but ${text} has type ${actual}.`, suggestion, target, `should be ${expected}`);
  }
  return result;
}
