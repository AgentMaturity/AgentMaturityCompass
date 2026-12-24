import { readFileSync } from "node:fs";
import { relative } from "node:path";
import YAML from "yaml";
import type { z } from "zod";

/** A file that AMC writes back as a whole and cannot read. It stays as it is, because the next save would replace what stands in it. */
export class UnreadableFileError extends Error {
  constructor(readonly file: string, reason: string, cause: unknown) {
    super(`AMC cannot read ${file}: ${reason}. AMC left the file as it is. Correct it or put back an earlier copy, then try again.`, { cause });
    this.name = "UnreadableFileError";
  }
}

/** A starting file that a person filled in already. A fresh one would lose what stands in it, so it stays as it is. */
export class StartingFileKeptError extends Error {
  constructor(file: string, next: string) {
    super(`${file} is there already with settings of its own, so AMC left it as it is. ${next}`);
    this.name = "StartingFileKeptError";
  }
}

/** What stands in a JSON or YAML file, checked against `schema` and otherwise untouched. Null when the file is not there. */
export function readWholeFile<S extends z.ZodType>(workspace: string, path: string, schema: S): z.input<S> | null {
  const file = relative(workspace, path);
  let text: string, value: unknown;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new UnreadableFileError(file, "it cannot be opened", error);
  }
  try {
    value = path.endsWith(".json") ? JSON.parse(text) : YAML.parse(text);
  } catch (error) {
    const line = error instanceof YAML.YAMLParseError ? error.linePos?.[0].line : undefined;
    throw new UnreadableFileError(file, line === undefined ? "its content is damaged" : `there is a mistake in line ${line}`, error);
  }
  const checked = schema.safeParse(value);
  if (checked.success) return value as z.input<S>;
  const place = checked.error.issues[0]?.path.join(".");
  throw new UnreadableFileError(file, value === null || value === undefined ? "it is empty" : place ? `${place} has no value that AMC can use`
    : "it holds a list or plain text where named settings belong", checked.error);
}
