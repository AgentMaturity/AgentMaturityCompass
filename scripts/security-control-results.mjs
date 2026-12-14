/** Empty means all named tests ran and passed. Missing scopes and partial parameter sets fail closed. */
export function checkSecurityCases(cases, results) {
  if (!cases?.length) return ["no required cases"];
  const failures = [];
  for (const [file, title, scope] of cases) {
    const matches = results.get(file)?.filter(t => t.name.includes(title) && (!scope || t.fullName.includes(scope)));
    if (!matches?.length || !matches.every(t => t.state === "passed")) failures.push(file + " " + title);
  }
  return failures;
}
