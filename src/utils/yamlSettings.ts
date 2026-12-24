import { relative } from "node:path";
import { isDeepStrictEqual } from "node:util";
import YAML from "yaml";
import { z } from "zod";
import { pathExists, readUtf8 } from "./fs.js";
import { readWholeFile, UnreadableFileError } from "./readWholeFile.js";

/**
 * A YAML file of settings to change in place: what AMC does not set stays as its owner wrote it, comments too. A file
 * that is not there, or is empty, opens as empty settings. One that does not fit `shape` is refused and stays.
 */
export function openSettings(workspace: string, path: string, shape: z.ZodType = z.looseObject({})): YAML.Document {
  readWholeFile(workspace, path, shape.nullable());
  const document: YAML.Document = YAML.parseDocument(pathExists(path) ? readUtf8(path) : "");
  if (document.contents === null || YAML.isScalar(document.contents)) document.contents = document.createNode({});
  // Each place gets its own copy of what `*name` points to, so a change in one place stays there.
  try {
    YAML.visit(document, { Alias: (_key, alias) => {
      const copy = document.createNode(alias.toJS(document, { maxAliasCount: 100 }) as unknown);
      copy.comment = alias.comment;
      return copy;
    } });
  } catch (error) {
    throw new UnreadableFileError(relative(workspace, path), "a part of it points to itself", error);
  }
  return document;
}

export const settingsText = (document: YAML.Document): string => document.toString({ lineWidth: 0 });

const named = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Sets one value. A heading on the way that has nothing under it yet, such as `limits:`, takes it. */
export function putSetting(document: YAML.Document, path: readonly string[], next: unknown): void {
  for (let length = 1; length < path.length; length += 1) {
    if (document.getIn(path.slice(0, length)) === null) putSetting(document, path.slice(0, length), {});
  }
  const node = document.getIn(path, true), value = document.createNode(next);
  // A comment beside the old value moves above the new list or group: `limits: # agreed in May`.
  if (YAML.isNode(node) && YAML.isCollection(value)) value.commentBefore = node.commentBefore ?? node.comment;
  document.setIn(path, YAML.isCollection(value) ? value : next);
}

/** Writes what differs between the two into the document. A value that is in neither stays, so a field that AMC does not know does too. */
export function changeSettings(document: YAML.Document, before: Record<string, unknown>, after: Record<string, unknown>, at: readonly string[] = []): void {
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const old = before[key], next = after[key], path = [...at, key];
    if (isDeepStrictEqual(old, next)) continue;
    if (next === undefined) document.deleteIn(path);
    else if (named(old) && named(next)) changeSettings(document, old, next, path);
    else if (Array.isArray(old) && Array.isArray(next) && isDeepStrictEqual(next.slice(0, old.length), old)) for (const item of next.slice(old.length)) document.addIn(path, item);
    else putSetting(document, path, next);
  }
}

/** The list of check suites in `eval-harness.yaml` or an agent's own one. A suite whose id or name is there is left alone. */
export function addSuites(workspace: string, path: string, suites: ReadonlyArray<{ readonly id?: string; readonly name: string }>): string {
  const document = openSettings(workspace, path, z.looseObject({ suites: z.array(z.looseObject({})).nullish() }));
  const there = (document.toJS() as { suites?: Array<Record<string, unknown>> | null }).suites;
  if (!there) putSetting(document, ["suites"], []);
  for (const suite of suites) {
    if (!there?.some((row) => row.name === suite.name || (suite.id !== undefined && row.id === suite.id))) document.addIn(["suites"], suite);
  }
  return settingsText(document);
}
