import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { canonicalize } from "../utils/json.js";
import { inCopy } from "./chatCopy.js";
import type { ArgumentCoercion, ToolDefinition } from "./toolTypes.js";

/**
 * Argument snapshotting for the tool pipeline.
 *
 * Two jobs, and both matter for evidence rather than for tidiness:
 *
 * - Detach. The caller keeps its own object; a caller that could mutate
 *   arguments after a guard read them would have the pipeline decide on one
 *   call and run another.
 * - Refuse silently-lossy values. `JSON.stringify` drops `undefined` members,
 *   turns `NaN` into `null` and throws on `BigInt`. A tool call whose recorded
 *   arguments differ from the ones it ran is worse than a rejected call, so
 *   these are rejected at the boundary instead.
 */

const LOSSY = "tool arguments must be losslessly JSON-serializable";

function assertJsonSafe(value: unknown, path: string): void {
  if (value === null) return;
  switch (typeof value) {
    case "string":
    case "boolean":
      return;
    case "number":
      if (!Number.isFinite(value)) throw new TypeError(`${LOSSY} (${path} is ${String(value)})`);
      return;
    case "object": {
      if (Array.isArray(value)) {
        value.forEach((item, index) => assertJsonSafe(item, `${path}[${index}]`));
        return;
      }
      for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
        // Object.entries skips nothing, so an explicit `undefined` member is
        // visible here — which is exactly the value JSON would drop.
        assertJsonSafe(item, `${path}.${key}`);
      }
      return;
    }
    default:
      throw new TypeError(`${LOSSY} (${path} is ${typeof value})`);
  }
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const item of Object.values(value as Record<string, unknown>)) deepFreeze(item);
    Object.freeze(value);
  }
  return value;
}

/** A detached, deep-frozen copy. Throws rather than record something lossy. */
export function freezeToolArguments(input: Record<string, unknown>): Readonly<Record<string, unknown>> {
  assertJsonSafe(input, "arguments");
  return deepFreeze(JSON.parse(JSON.stringify(input)) as Record<string, unknown>);
}

type SchemaValidator = ReturnType<AjvJsonSchemaValidator["getValidator"]>;
/** One compiled validator per published schema, each in its own Ajv instance so one tool's `$id` never selects another's. */
const validators = new WeakMap<object, SchemaValidator>();

/**
 * Why `args` do not satisfy a tool's published JSON schema, or null when they do (or no schema is published). Checked
 * before any stage that spends something on the call (PXA-22): an approval for a call the body would reject is a
 * question nobody should have been asked. A schema that does not compile fails closed.
 */
export function argumentSchemaError(schema: Record<string, unknown> | undefined, args: unknown): string | null {
  if (schema === undefined) return null;
  let validate = validators.get(schema);
  if (validate === undefined) {
    try {
      validate = new AjvJsonSchemaValidator().getValidator(schema as Parameters<AjvJsonSchemaValidator["getValidator"]>[0]);
    } catch (error: unknown) {
      return `the published argument schema does not compile: ${error instanceof Error ? error.message : String(error)}`;
    }
    validators.set(schema, validate);
  }
  const result = validate(args);
  return result.valid ? null : `arguments do not match the published schema: ${result.errorMessage ?? "invalid"}`;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const jsonType = (value: unknown): string => value === null ? "null" : Array.isArray(value) ? "array"
  : typeof value === "number" && Number.isInteger(value) ? "integer" : typeof value;
const INTEGER_TEXT = /^-?(0|[1-9]\d*)$/;
const NUMBER_TEXT = /^-?(0|[1-9]\d*)(\.\d+)?$/;

/** `value` read as `schema` asks, one well-known drift at a time; anything else is returned as it came. */
function coerceValue(schema: unknown, value: unknown, field: string, exact: ReadonlySet<string>, out: ArgumentCoercion[]): unknown {
  // A union, an anyOf or no type at all: choosing would be a guess.
  if (!isRecord(schema) || typeof schema.type !== "string" || exact.has(field)) return value;
  const type = schema.type;
  if (type === "object" && isRecord(value) && isRecord(schema.properties)) {
    const properties = schema.properties, required = new Set(Array.isArray(schema.required) ? schema.required : []);
    const result: [string, unknown][] = [];
    for (const [key, item] of Object.entries(value)) {
      const name = field === "" ? key : `${field}.${key}`, declared = Object.hasOwn(properties, key) ? properties[key] : undefined;
      // Null for an optional field means "not given", except on a string field (a path, a pattern): there it stays an error.
      if (item === null && !required.has(key) && isRecord(declared) && typeof declared.type === "string"
        && declared.type !== "string" && declared.type !== "null" && !exact.has(name)) {
        out.push({ field: name, from: "null", to: "omitted" });
        continue;
      }
      result.push([key, coerceValue(declared, item, name, exact, out)]);
    }
    // fromEntries defines own keys, so a key named __proto__ stays a key and never reaches the prototype setter.
    return Object.fromEntries(result);
  }
  if ((type === "integer" || type === "number") && typeof value === "string" && (type === "integer" ? INTEGER_TEXT : NUMBER_TEXT).test(value)) {
    const number = Number(value);
    if (!Number.isFinite(number) || (type === "integer" && !Number.isSafeInteger(number))) return value;
    out.push({ field, from: "string", to: type });
    return number;
  }
  if (type === "boolean" && (value === "true" || value === "false")) {
    out.push({ field, from: "string", to: "boolean" });
    return value === "true";
  }
  if (type === "array") {
    const items = isRecord(schema.items) ? schema.items : undefined, itemType = items?.type;
    if (typeof value === "string" && itemType !== "string" && value.trimStart().startsWith("[")) {
      let parsed: unknown;
      try { parsed = JSON.parse(value); } catch { return value; }
      // Text that starts with "[" and parses is a JSON array.
      out.push({ field, from: "string", to: "array" });
      return (parsed as unknown[]).map((item) => coerceValue(items, item, `${field}[]`, exact, out));
    }
    if (Array.isArray(value)) return value.map((item) => coerceValue(items, item, `${field}[]`, exact, out));
    // One value of the items' own type, where a one-element array is asked for. A string that reads as a list is not one.
    const kind = jsonType(value);
    if (typeof itemType === "string" && (kind === itemType || (itemType === "number" && kind === "integer"))
      && !(typeof value === "string" && value.trimStart().startsWith("["))) {
      out.push({ field, from: kind, to: "array" });
      return [coerceValue(items, value, `${field}[]`, exact, out)];
    }
  }
  return value;
}

/**
 * HP-14: why a call that does not fit the schema names one parameter twice (under its own name and a declared alias, or
 * two aliases) with different values, or null. Choosing one of the two would be a guess, so the call is refused.
 */
export function aliasConflict(definition: Pick<ToolDefinition, "parameters" | "argumentDrift"> | undefined,
  args: Readonly<Record<string, unknown>>): string | null {
  const aliases = definition?.argumentDrift?.aliases, schema = definition?.parameters;
  if (aliases === undefined || schema === undefined || argumentSchemaError(schema, args) === null) return null;
  const sent = new Map<string, { readonly names: string[]; readonly values: Set<string> }>();
  for (const [alias, name] of Object.entries(aliases)) {
    for (const key of [alias, name]) {
      if (!Object.hasOwn(args, key)) continue;
      const group = sent.get(name) ?? { names: [], values: new Set<string>() };
      if (!group.names.includes(key)) { group.names.push(key); group.values.add(canonicalize(args[key])); }
      sent.set(name, group);
    }
  }
  for (const [name, group] of sent) {
    if (group.values.size > 1) return `the arguments name "${name}" twice, as ${group.names.map((key) => `"${key}"`).join(" and ")}, with different values; send it once, as "${name}"`;
  }
  return null;
}

/**
 * HP-14: a native tool's arguments with harmless, well-known schema drift undone, or null to use them as they came. Only
 * for a tool that opts in with `argumentDrift`. Coerced: a number or boolean sent as its text, `null` for an optional
 * non-string field, a single value where a one-element array is asked for, an array sent as JSON text, and a declared
 * alias of a parameter name (renamed only when the parameter itself is absent). Only a call that fails the schema as
 * sent is coerced. Never: a string field (paths,
 * commands, patterns, content), a field the tool marks exact, a missing required value, a union type, a truncation.
 * The result is used only when it then satisfies the published schema; otherwise the call goes on exactly as sent.
 */
export function coerceToolArguments(definition: Pick<ToolDefinition, "parameters" | "argumentDrift"> | undefined,
  args: Readonly<Record<string, unknown>>): { readonly arguments: Record<string, unknown>; readonly coercions: readonly ArgumentCoercion[] } | null {
  const drift = definition?.argumentDrift, schema = definition?.parameters;
  // A call that already fits the schema is never touched, aliases included: base behaviour stays byte for byte.
  if (drift === undefined || schema === undefined || argumentSchemaError(schema, args) === null) return null;
  if (aliasConflict(definition, args) !== null) return null;
  const coercions: ArgumentCoercion[] = [];
  const declared = isRecord(schema.properties) ? schema.properties : {};
  let renamed: Record<string, unknown> = { ...args };
  for (const [alias, name] of Object.entries(drift.aliases ?? {})) {
    if (!Object.hasOwn(renamed, alias) || Object.hasOwn(declared, alias)) continue;
    const { [alias]: value, ...rest } = renamed;
    // The same value under both names is one argument: the other name is dropped (a different value is a conflict).
    const twice = Object.hasOwn(renamed, name);
    renamed = twice ? rest : { ...rest, [name]: value };
    coercions.push({ field: name, from: `name ${alias}`, to: twice ? `name ${name}, sent twice with one value` : `name ${name}` });
  }
  const coerced = argumentSchemaError(schema, renamed) === null ? renamed
    : coerceValue(schema, renamed, "", new Set(drift.exact ?? []), coercions) as Record<string, unknown>;
  return coercions.length > 0 && argumentSchemaError(schema, coerced) === null ? { arguments: coerced, coercions } : null;
}

/**
 * Everything that AMC does with the arguments of a call before anything judges them: known drift undone, and in a chat that
 * works in a copy of the folder the place of that copy before the path. Null: they count as they came.
 */
export function settledArguments(definition: Pick<ToolDefinition, "parameters" | "argumentDrift"> | undefined, toolName: string,
  args: Readonly<Record<string, unknown>>, copy: string | undefined): ReturnType<typeof coerceToolArguments> {
  const mended = coerceToolArguments(definition, args), there = copy === undefined ? null : inCopy(copy, toolName, mended?.arguments ?? args);
  return there === null ? mended : { arguments: there.arguments, coercions: [...(mended?.coercions ?? []), ...there.coercions] };
}
