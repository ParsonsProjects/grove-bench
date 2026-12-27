/**
 * A program's arguments as typed on one line. Split at spaces; double quotes
 * keep one with spaces together ("C:\My Files", --dir="C:\My Files"), and ""
 * inside them is a quote. A quote counts only at the start of an argument or
 * after its =, so JSON and names such as O'Brien stay as typed. A backslash
 * is only a backslash: Windows paths are full of them.
 */
export function splitArgs(line: string): string[] {
  const args: string[] = [];
  let i = 0;
  while (i < line.length) {
    if (/\s/.test(line[i])) { i++; continue; }
    let arg = '';
    let quoted = false;
    let opened = false;
    for (; i < line.length && (quoted || !/\s/.test(line[i])); i++) {
      const c = line[i];
      if (quoted) {
        if (c !== '"') arg += c;
        else if (line[i + 1] === '"') { arg += c; i++; }
        else quoted = false;
      } else if (c === '"' && !opened && (arg === '' || arg.endsWith('='))) {
        quoted = opened = true;
      } else {
        arg += c;
      }
    }
    args.push(arg);
  }
  return args;
}

/** Arguments on one line, which splitArgs reads back as they were. */
export function joinArgs(args: readonly string[]): string {
  return args.map((arg) => (arg === '' || /\s|^"|="/.test(arg) ? `"${arg.replaceAll('"', '""')}"` : arg)).join(' ');
}
