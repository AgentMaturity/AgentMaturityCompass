/** Make may read a named build file, or the default Makefile in its working directory. */
export function ordinaryMakeArgs(argv: readonly string[]): boolean {
  for (let index = 0; index < argv.length; index++) {
    const word = argv[index]!;
    if (word === "-C" || word === "-f") {
      const path = argv[++index];
      if (!path || /^[-/]/u.test(path) || /[^A-Za-z0-9_./ -]/u.test(path) || path.split("/").includes("..")) return false;
    } else if (word.startsWith("-")) {
      if (!/^(?:-j[0-9]*|-[ksnB])$/u.test(word)) return false;
    } else if (!word || /[^A-Za-z0-9_./-]/u.test(word)) {
      return false;
    }
  }
  return true;
}

// The program is a conservative printable-ASCII text check. Backslashes can change lexical spelling.
const unsupportedAwkText = /[^ -~]|[|>@`\\]|system|getline|close *\(|fflush|ENVIRON|PROCINFO/u;
const awkControlVariables = new Set(["ARGC", "ARGV", "ARGIND", "FILENAME", "ENVIRON", "PROCINFO", "SYMTAB",
  "FUNCTAB", "LINT", "TEXTDOMAIN", "BINMODE"]);

function ordinaryAwkAssignment(word: string): boolean {
  const match = /^([A-Za-z_][A-Za-z0-9_]*)=/u.exec(word);
  return match !== null && !awkControlVariables.has(match[1]!) && !word.includes("\\");
}

/** Parse the two supported options before selecting an inline program and its data files. */
export function ordinaryAwkArgs(argv: readonly string[]): boolean {
  let index = 0;
  for (let option = argv[0]; option?.startsWith("-F") || option === "-v"; option = argv[index]) {
    // `-F:` and `-F :` both give a field separator; `-v` takes one `name=value` word.
    const joined = option.length > 2;
    const value = joined ? option.slice(2) : argv[index + 1];
    if (value === undefined) return false;
    if (option === "-v" ? !ordinaryAwkAssignment(value) : value.startsWith("-")) return false;
    index += joined ? 1 : 2;
  }
  const program = argv[index];
  if (!program?.trim() || program.startsWith("-") || unsupportedAwkText.test(program)) return false;
  return argv.slice(index + 1).every(file => file.length > 0 && !file.startsWith("-") && !file.includes("="));
}
