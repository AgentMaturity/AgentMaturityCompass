/** The file of `amc ask --shape`: a JSON schema on this computer that describes an object. AMC never fetches a part of it. */
import { readFileSync, realpathSync, statSync } from "node:fs";
import { basename, relative, resolve } from "node:path";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { freezeToolArguments } from "../../tools/toolArguments.js";
import { sha256Hex } from "../../utils/hash.js";
import { isWithin } from "../../utils/pathSafety.js";
import { AskRefusal } from "./askWords.js";

const MAX_SHAPE_BYTES = 64 * 1024;
const WEB = "A shape is read from a file on this computer, not from a web address.";

export interface Shape {
  readonly schema: Readonly<Record<string, unknown>>;
  readonly fits: (value: unknown) => boolean;
  readonly path: string;
  readonly shapeSha256: string;
}

/** What the record holds: the fingerprint of the file, and its place only inside the folder where AMC works. */
export const shapeNote = ({ path, shapeSha256 }: Shape, folder: string): { readonly shapeSha256: string; readonly shape?: string } =>
  ({ shapeSha256, ...(isWithin(folder, path) ? { shape: relative(folder, path) } : {}) });

const webAddress = (text: string): boolean => /^([a-z][a-z0-9+.-]*:)?\/\//i.test(text);

function refuseOutsideParts(value: unknown): void {
  if (typeof value !== "object" || value === null) return;
  for (const [key, part] of Object.entries(value)) {
    if (/^\$(ref|dynamicRef|recursiveRef)$/.test(key) && typeof part === "string" && !part.startsWith("#")) {
      throw new AskRefusal(webAddress(part) ? WEB : `A shape is one file. Put the part that "$ref" names into the same file, below "$defs".`);
    }
    refuseOutsideParts(part);
  }
}

export function readShape(written: string, folder: string): Shape {
  if (webAddress(written)) throw new AskRefusal(WEB);
  const path = resolve(folder, written), name = basename(path);
  let bytes: Buffer;
  try {
    const found = statSync(path);
    if (!found.isFile()) throw new Error("not a file");
    if (found.size > MAX_SHAPE_BYTES) throw new AskRefusal(`The file ${name} is too large for a shape. AMC takes up to ${MAX_SHAPE_BYTES / 1024} KB.`);
    bytes = readFileSync(path);
  } catch (error) {
    if (error instanceof AskRefusal) throw error;
    throw new AskRefusal(`AMC cannot read the file ${name}. Name a file with a JSON schema after --shape.`);
  }
  let whole: unknown;
  try { whole = JSON.parse(bytes.toString("utf8")); } catch { throw new AskRefusal(`The file ${name} holds no JSON. It needs a JSON schema that describes an object.`); }
  if (typeof whole !== "object" || whole === null || Array.isArray(whole) || (whole as { type?: unknown }).type !== "object") {
    throw new AskRefusal(`The file ${name} must describe an object, so it needs "type": "object".`);
  }
  refuseOutsideParts(whole);
  // Which edition of the language it is written in is for editors. Some AI companies refuse a function that names it.
  const { $schema: _edition, ...rest } = whole as Record<string, unknown>;
  const schema = freezeToolArguments(rest);
  let check: (value: unknown) => { valid: boolean };
  try {
    if ("$async" in schema) throw new Error("not for an answer");
    check = new AjvJsonSchemaValidator().getValidator(schema);
  } catch { throw new AskRefusal(`AMC cannot check answers with the file ${name}, because its JSON schema has a mistake.`); }
  return { schema, fits: value => check(value).valid, path: realpathSync(path), shapeSha256: sha256Hex(bytes) };
}
