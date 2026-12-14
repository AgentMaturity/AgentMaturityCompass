import { lstatSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, parse, resolve, sep } from "node:path";
import { integrateAdapterHint } from "./integrateAdapterHint.js";
import { generateScaffold, listAvailableFrameworks, type IntegrationScaffold } from "./integrationScaffold.js";

type Print = (line: string) => void;
const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false });

// Check every prefix, including user-supplied parents. macOS aliases /var and /tmp
// to /private. A final exclusive create also protects an existing or dangling target.
function directories(path: string, create: boolean) {
  const root = parse(path).root;
  let cursor = root;
  for (const part of path.slice(root.length).split(sep).filter(Boolean)) {
    cursor = join(cursor, part);
    if (process.platform === "darwin" && (cursor === "/var" || cursor === "/tmp")
        && realpathSync(cursor) === "/private" + cursor) continue;
    if (create && !stat(cursor)) mkdirSync(cursor, { mode: 0o700 });
    const entry = stat(cursor);
    if (!entry) return;
    if (!entry.isDirectory() || entry.isSymbolicLink()) throw Error(`Choose a plain directory. Cannot use ${cursor}`);
  }
}

function writeFiles(directory: string, files: IntegrationScaffold["files"], print: Print) {
  if (!directory.trim()) throw Error("Supply a directory after --output-dir.");
  const targets = files.map(file => {
    const parts = file.path.split("/");
    if (parts.some(part => !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/u.test(part))) {
      throw Error(`Unsafe template path ${file.path}`);
    }
    const path = join(resolve(directory), ...parts);
    directories(dirname(path), false);
    return { path, content: file.content };
  });
  const existing = targets.filter(target => stat(target.path));
  if (existing.length) throw Error("Files already exist. Nothing written.\n" + existing.map(t => t.path).join("\n"));
  if (new Set(targets.map(target => target.path)).size !== targets.length) throw Error("Duplicate template path.");
  for (const target of targets) {
    directories(dirname(target.path), true);
    writeFileSync(target.path, target.content, { flag: "wx", mode: 0o600 });
    print(`Wrote ${target.path}`);
  }
}

export function integrateScaffoldCli(framework: string, outputDir: string | undefined, print: Print): number {
  const hint = integrateAdapterHint(framework);
  if (hint) {
    hint.forEach(line => print(line));
    if (outputDir === undefined) return 0;
    if (framework !== "langchain") {
      print(`No files available for ${framework}. Omit --output-dir to see only the adapter command.`);
      return 1;
    }
  }
  const available = listAvailableFrameworks();
  const name = framework === "custom" ? "custom" : available.find(item => item.id === framework)?.id;
  if (!name) {
    print(`Unknown framework: ${framework}`);
    print("Available frameworks");
    for (const item of available) print(`  ${item.id} — ${item.language} — ${item.description}`);
    return 1;
  }
  const scaffold = generateScaffold(name);
  print(`AMC integration files for ${scaffold.framework} (${scaffold.language})`);
  if (outputDir === undefined) {
    for (const file of scaffold.files) print(`  ${file.path} — ${file.description}`);
    print("Preview only. Use --output-dir <dir> to write these files.");
  } else {
    try {
      writeFiles(outputDir, scaffold.files, print);
    } catch (error) {
      print(error instanceof Error ? error.message : "Could not write the integration files.");
      return 1;
    }
  }
  scaffold.instructions.forEach((line, index) => print(`${index + 1}. ${line}`));
  print("The bridge requires a valid lease for each event. These files do not obtain one. Nothing is recorded until you supply a valid lease.");
  return 0;
}
