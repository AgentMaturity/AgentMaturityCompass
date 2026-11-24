/** A delimiter inside a bracket expression is ambiguous across sed implementations.
 * Accept ordinary ranges and POSIX character classes only when they contain no delimiter or escape. */
function fieldEnd(script: string, at: number, delimiter: string, pattern: boolean): number {
  const bracket = /\[(?:\[:[a-z]+:\]|[^\[\]\\])+\]/y;
  while (at < script.length) {
    const char = script[at++]!;
    if (char === delimiter) return at;
    if (char === "\\") {
      const escaped = script[at++];
      if (!escaped || (escaped !== delimiter && !/[1-9]/u.test(escaped) && !"\\.&*^$+?()[]{}|".includes(escaped))) return -1;
    } else if (pattern && char === "[") {
      bracket.lastIndex = at - 1;
      const match = bracket.exec(script);
      if (!match || match[0] === "[^]" || match[0].includes(delimiter)) return -1;
      at = bracket.lastIndex;
    }
  }
  return -1;
}

function skipSpaces(script: string, at: number): number {
  while (script[at] === " " || script[at] === "\t") at++;
  return at;
}

function commandEnd(script: string, start: number): number {
  const address = /(?:\d+(?:,\d+)?|\$)/y;
  address.lastIndex = start;
  let at = start;
  if (script[at] === "/") {
    at = fieldEnd(script, at + 1, "/", true);
    if (at < 0) return -1;
  } else if (address.test(script)) {
    at = address.lastIndex;
  }
  at = skipSpaces(script, at);
  const command = script[at++];
  if (command && "pdq=".includes(command)) return at;
  if (command !== "s") return -1;
  const delimiter = script[at++];
  if (!delimiter || !/[!-~]/u.test(delimiter) || "\\[]".includes(delimiter)) return -1;
  at = fieldEnd(script, at, delimiter, true);
  if (at < 0) return -1;
  at = fieldEnd(script, at, delimiter, false);
  if (at < 0) return -1;
  while (at < script.length && /[gpiI0-9]/u.test(script[at]!)) at++;
  return at;
}

function ordinaryScript(script: string): boolean {
  if (/[\x00-\x08\x0a-\x1f\x7f]/u.test(script)) return false;
  let at = skipSpaces(script, 0);
  if (at === script.length) return false;
  while (at < script.length) {
    const end = commandEnd(script, at);
    if (end < 0) return false;
    at = skipSpaces(script, end);
    if (at === script.length) return true;
    if (script[at] !== ";") return false;
    at = skipSpaces(script, at + 1);
  }
  return true;
}

/** Only an inline, fully understood edit program can use a prefix grant. */
export function ordinarySedArgs(argv: readonly string[]): boolean {
  let hasScript = false, operands = false;
  for (let at = 0; at < argv.length; at++) {
    const word = argv[at]!;
    if (!operands && word === "-e") {
      const script = argv[++at];
      if (script === undefined || !ordinaryScript(script)) return false;
      hasScript = true;
    } else if (!operands && (word === "--posix" || /^-[nErsuz]+$/u.test(word))) {
      continue;
    } else {
      // GNU option permutation may reinterpret an option-shaped filename.
      if (word.startsWith("-") && word !== "-") return false;
      if (!hasScript && !ordinaryScript(word)) return false;
      hasScript = true;
      operands = true;
    }
  }
  return hasScript;
}
