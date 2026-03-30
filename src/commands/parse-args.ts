export function tokenizeCommandLine(line: string): string[] {
  const tokens: string[] = [];
  let i = 0;
  const s = line.trim();
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i]!)) i++;
    if (i >= s.length) break;
    const c = s[i]!;
    if (c === '"' || c === "'") {
      const q = c;
      i++;
      let buf = "";
      while (i < s.length && s[i] !== q) {
        buf += s[i]!;
        i++;
      }
      if (s[i] === q) i++;
      tokens.push(buf);
      continue;
    }
    let buf = "";
    while (i < s.length && !/\s/.test(s[i]!)) {
      buf += s[i]!;
      i++;
    }
    tokens.push(buf);
  }
  return tokens;
}

export interface ParsedArgs {
  positional: string[];
  flags: Record<string, string | boolean>;
}

export function parseFlags(tokens: string[]): ParsedArgs {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (const t of tokens) {
    if (t.startsWith("--")) {
      const body = t.slice(2);
      const eq = body.indexOf("=");
      if (eq === -1) flags[body] = true;
      else flags[body.slice(0, eq)] = body.slice(eq + 1);
    } else positional.push(t);
  }
  return { positional, flags };
}
