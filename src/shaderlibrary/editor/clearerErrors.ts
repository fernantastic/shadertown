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

export function clearerErrors(source: string, error: string, label: string): ClearerError[] {
  const uncommented = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, value => value.replace(/[^\r\n]/g, " "));
  if (/^[\t ]*#\s*(?:if|ifdef|ifndef)\b/m.test(uncommented)) return [];
  const macros = new Set([...uncommented.matchAll(/^[\t ]*#\s*(?:define|undef)\s+([A-Za-z_]\w*)/gm)].map(match => match[1]));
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
  const resolve = (name: string, use: Token) => {
    if (macros.has(name)) return undefined;
    const candidates = tokens.flatMap((token, i) => {
      if (token.text !== name || token.start >= use.start || !typePattern.test(tokens[i - 1]?.text ?? "")) return [];
      if (!["=", ";", ",", ")", "["].includes(tokens[i + 1]?.text)) return [];
      if (!token.scope.every((value, index) => use.scope[index] === value)) return [];
      if (tokens[i + 1]?.text === "," || tokens[i + 1]?.text === ")") return [];
      return [{ token, type: tokens[i - 1], index: i }];
    });
    for (const signatures of functions.values()) {
      for (const fn of signatures) {
        const end = close(fn.index + 1);
        const body = tokens[end + 2];
        if (tokens[end + 1]?.text !== "{" || !body?.scope.every((value, index) => use.scope[index] === value)) continue;
        for (const param of fn.params) {
          const parts = param.filter(item => !["const", "in", "out", "inout", "highp", "mediump", "lowp"].includes(item.text));
          if (parts[1]?.text === name && typePattern.test(parts[0].text)) {
            candidates.push({ token: { ...parts[1], scope: body.scope }, type: parts[0], index: tokens.indexOf(parts[1]) });
          }
        }
      }
    }
    const candidate = candidates.sort((a, b) => b.token.scope.length - a.token.scope.length || b.token.start - a.token.start)[0];
    return candidate && tokens[candidate.index + 1]?.text !== "[" ? candidate : undefined;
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
    if (tokens[i + 1]?.text === "(" && !declarations.has(i) && /no matching|overload|argument/i.test(diagnostic)) {
      if (!diagnostic.includes(`'${token.text}'`) && !diagnostic.includes(`"${token.text}"`)) continue;
      const signatures = functions.get(token.text);
      if (signatures?.length !== 1) continue;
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
        if (arg.length !== 1) return;
        const declaration = resolve(arg[0].text, arg[0]);
        const parameter = fn.params[index].filter(item => !["const", "in", "out", "inout", "highp", "mediump", "lowp"].includes(item.text));
        if (!declaration || parameter.length !== 2 || !typePattern.test(parameter[0].text) || declaration.type.text === parameter[0].text) return;
        const expected = parameter[0].text;
        if (["int", "uint", "float"].includes(expected) && ["int", "uint", "float"].includes(declaration.type.text)) return;
        const article = /^[aeiou]/.test(expected) ? "an" : "a";
        let suggestion = `Suggestion: line ${line(declaration.token.start)} > Make ${arg[0].text} ${article} ${expected}.`;
        const init = tokens[declaration.index + 2];
        if (expected === "float" && tokens[declaration.index + 1]?.text === "=" && /^(?:\d+\.\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(init?.text ?? "") && tokens[declaration.index + 3]?.text === ";") {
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
  return result;
}
