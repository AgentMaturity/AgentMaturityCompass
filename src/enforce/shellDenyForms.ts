/** Git's own options that take the next word. Each one can also carry its value after "=". */
const GIT_WITH_VALUE = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--super-prefix", "--attr-source"]);

/** `git -C . push` is a `git push`. Only Git's options before its own command are left out; without one there is no extra text. */
function gitTexts(argv: readonly string[]): string[] {
  let at = 0;
  while (at < argv.length && argv[at]!.startsWith("-")) at += GIT_WITH_VALUE.has(argv[at]!) ? 2 : 1;
  return at === 0 || at >= argv.length ? [] : [["git", ...argv.slice(at)].join(" ")];
}

/** Whether a call of Git brings settings that can give another command of Git a new word, so that nobody can read what it does. */
export function gitBringsAlias(words: readonly string[]): boolean {
  return words.some((word, at) => /^GIT_CONFIG(?!_NOSYSTEM)(?:_\w+)?=/.test(word)
    || (["-c", "--config-env"].includes(words[at - 1] ?? "") ? /^(?:alias|include|includeif)\./i : /^--config-env=(?:alias|include|includeif)\./i).test(word));
}

/** Extra texts for deny rules only. Keep the actual argv intact for allow rules, evidence and execution. */
export function canonicalDenyTexts(words: readonly string[]): string[] {
  const start = words.findIndex(word => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word));
  if (start === -1) return [];
  const binary = words[start]!;
  const name = binary.startsWith("/") ? binary.slice(binary.lastIndexOf("/") + 1) : binary;
  const argv = words.slice(start + 1);
  if (name === "git") return gitTexts(argv);
  // dd takes named operands in any order. Only a whole operand starting with if= selects the input.
  if (name === "dd") {
    const inputs = argv.filter(word => word.startsWith("if="));
    return inputs.length ? [["dd", ...inputs, ...argv.filter(word => !word.startsWith("if="))].join(" ")] : [];
  }
  if (name !== "rm" && name !== "chmod" && name !== "mv") return [];

  const operands: string[] = [];
  let recursive = false, force = false, endOptions = false;
  for (const word of argv) {
    if (!endOptions && word === "--") { endOptions = true; continue; }
    if (!endOptions && name === "mv" && word.startsWith("-") && word !== "-"
      && !/^(?:-[bfhinvT]+|--(?:verbose|force|interactive|no-clobber|no-target-directory))$/.test(word)) return [];
    if (!endOptions && /^-[A-Za-z]+$/.test(word) && (name !== "chmod" || /^-[RHLPcfhv]+$/.test(word))) {
      recursive ||= name === "rm" ? /[rR]/.test(word) : word.includes("R");
      force ||= word.includes("f");
    } else if (!endOptions && word.startsWith("--")) {
      // In chmod's --reference form the mode is read from a file, not a numeric operand.
      if (name === "chmod" && (word === "--reference" || word.startsWith("--reference="))) return [];
      recursive ||= word === "--recursive";
      force ||= word === "--force";
    } else {
      operands.push(word);
    }
  }
  if (name === "mv") {
    const destination = operands.at(-1);
    const source = operands.slice(0, -1).find(word => word === "/*");
    return source && destination === "/dev/null" ? [[name, source, destination].join(" ")] : [];
  }
  if (name === "rm") return recursive && force ? targetTexts("rm -rf", operands) : [];
  const [mode, ...targets] = operands;
  if (mode !== "777") return [];
  return targetTexts(recursive ? "chmod -R 777" : "chmod 777", targets);
}

/** Each target is subject to the same option set, including targets after the first. */
function targetTexts(prefix: string, operands: readonly string[]): string[] {
  const whole = [prefix, ...operands].join(" ");
  return operands.length > 1 ? [whole, ...operands.map(operand => `${prefix} ${operand}`)] : [whole];
}
