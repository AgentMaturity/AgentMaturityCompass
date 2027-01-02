/** Empty means all named tests ran and passed. Missing scopes and partial parameter sets fail closed. */
export function checkSecurityCases(cases, results) {
  if (!cases?.length) return ["no required cases"];
  const failures = [];
  for (const [file, title] of cases) {
    const matches = results.get(file)?.filter(t => t.fullName === title);
    if (matches?.length !== 1 || matches[0].state !== "passed") failures.push(file + " " + title);
  }
  return failures;
}
