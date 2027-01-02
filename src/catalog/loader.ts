/**
 * Catalog loader (P1-09). Reads the documented tree only, parses YAML as data and refuses anything outside the
 * grammar: YAML errors or warnings, anchors, aliases, explicit tags, floats, unquoted dates, symlinks and stray
 * files. Nothing is imported or evaluated. Each fixture is hashed and parsed from the same bytes.
 */
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import type { z } from "zod";
import type { CrossStationProfile } from "../domains/stations.js";
import { sha256Hex } from "../utils/hash.js";
import { jurisdictionProfilesSchema, registerFileSchema, type JurisdictionProfile, type RegisterFile } from "./register.js";
import {
  catalogManifestSchema, controlRecordSchema, crossStationProfilesSchema, fixtureEnvelopeSchema, packManifestSchema, policyPackBindingMapSchema,
  producersFileSchema, publisherHostsSchema, questionnaireSchema, vocabularySchema, zodToCatalogIssues, type CatalogIssue, type CatalogManifest,
  type Vocabulary
} from "./schema.js";
import type { ControlRecord, FixtureEnvelope, PackManifest, PolicyPackBindingMap, ProducerRecord, Questionnaire } from "./types.js";

export interface LoadedFixture {
  /** Catalog-relative path, `fixtures/<controlId>/<polarity>/<name>.json`. */
  path: string;
  /** SHA-256 of the file bytes. */
  sha256: string;
  /** Parsed from the same bytes that were hashed; null when they do not parse. */
  envelope: FixtureEnvelope | null;
}

export interface LoadedCatalog {
  root: string;
  manifest: CatalogManifest | null;
  vocabulary: Vocabulary | null;
  producers: ProducerRecord[];
  publisherHosts: string[];
  /** Keyed by pack id; `dir` is the folder under layers/. */
  packs: Map<string, { dir: string; file: string; manifest: PackManifest }>;
  controls: Map<string, ControlRecord>;
  /** Control id to its catalog-relative file. */
  controlFiles: Map<string, string>;
  /** Keyed by the path relative to catalog/fixtures/, as control tests name them. */
  fixtures: Map<string, LoadedFixture>;
  issues: CatalogIssue[];
  /** Descriptive composition templates, not additional controls or legal coverage. */
  crossStationProfiles?: CrossStationProfile[];
  /** Law-as-data registers keyed by register id (`registers/<id>.json`, P1-18). */
  registers?: Map<string, RegisterFile>;
  /** Jurisdiction profiles keyed by folder (`jurisdictions/<folder>/profiles.json`, P1-18). */
  jurisdictionProfiles?: Map<string, JurisdictionProfile[]>;
  /**
   * Self-reported questionnaires keyed by id (`questionnaires/<id>.yaml`, P1-53). Like the policy-pack binding map below,
   * they are outside every digest: no compiled plan reads them, so they never change the catalog a plan pins.
   */
  questionnaires?: Map<string, Questionnaire>;
  /** Built-in policy-pack settings to catalog binding parameters (`bindings/policy-packs.yaml`, P1-53). */
  policyPackBindings?: PolicyPackBindingMap;
}

const TOP_FILES = new Set(["README.md", "LICENSE.md", "CHANGELOG.md", "catalog.yaml", "vocabulary.yaml", "producers.yaml", "publisher-hosts.yaml"]);
/**
 * Governance records (P1-34, docs/catalog/GOVERNANCE.md): read by src/catalog/governance, never catalog content, so they
 * stay out of every digest and a changelog or review record never changes the catalog it describes.
 */
const GOVERNANCE = /^(governance\/(f5-confirmations\.yaml|reverify-before-publishing\.yaml|standards-licences\.md)|reviews\/[^/]+\/[^/]+\/[^/]+\.json)$/;
/** Admission reports (P1-33, docs/catalog/ADMISSION.md): checker output, outside every digest; nothing here reads them. */
const ADMISSION = /^admission\/[^/]+\.json$/;
const DECIMAL_INT = /^-?(0|[1-9][0-9]*)$/;
const DATE_LIKE = /^\d{4}-\d{2}-\d{2}/;

/** The shipped catalog: `<package>/catalog/`, from both src/catalog/ and dist/catalog/. */
export function defaultCatalogRoot(): string {
  return fileURLToPath(new URL("../../catalog/", import.meta.url));
}

function issue(code: string, file: string, message: string, path = "", controlId: string | null = null): CatalogIssue {
  return { code, severity: "error", file, controlId, path, message };
}

/** Every regular file under `dir`, catalog-relative with "/" separators; symlinks and other types are issues. */
function listFiles(root: string, dir: string, issues: CatalogIssue[]): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    const rel = relative(root, abs).split(sep).join("/");
    if (entry.isDirectory()) out.push(...listFiles(root, abs, issues));
    else if (entry.isFile()) out.push(rel);
    else issues.push(issue("CAT_STRAY_FILE", rel, "not a regular file (symlinks are refused)"));
  }
  return out;
}

/** YAML as plain data, or undefined with issues. */
export function parseYaml(text: string, file: string, issues: CatalogIssue[]): unknown {
  const doc = YAML.parseDocument(text, { uniqueKeys: true });
  const found: CatalogIssue[] = [...doc.errors, ...doc.warnings].map((e) => issue("CAT_YAML", file, e.message));
  YAML.visit(doc, {
    Alias() { found.push(issue("CAT_YAML_ALIAS", file, "aliases are refused")); },
    Node(_, node) {
      if (node.anchor) found.push(issue("CAT_YAML_ALIAS", file, `anchor &${node.anchor} is refused`));
      if (node.tag) found.push(issue("CAT_YAML_TAG", file, `explicit tag ${node.tag} is refused`));
      if (!YAML.isScalar(node)) return;
      if (typeof node.value === "number" && !DECIMAL_INT.test(node.source ?? "")) {
        found.push(issue("CAT_SCHEMA", file, `number ${String(node.source)} is not a decimal integer (no floats in catalog content)`));
      }
      if (typeof node.value === "string" && node.type === "PLAIN" && DATE_LIKE.test(node.value)) {
        found.push(issue("CAT_SCHEMA", file, `date ${node.value} must be quoted`));
      }
    }
  });
  issues.push(...found);
  return found.length ? undefined : doc.toJS();
}

export function parseWith<S extends z.ZodType>(schema: S, value: unknown, file: string, issues: CatalogIssue[], controlId: string | null = null): z.output<S> | null {
  if (value === undefined) return null;
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  issues.push(...zodToCatalogIssues(parsed.error, file, controlId));
  return null;
}

/** Non-integer numbers anywhere in a JSON value. */
function hasFloat(value: unknown): boolean {
  if (typeof value === "number") return !Number.isSafeInteger(value);
  if (value && typeof value === "object") return Object.values(value).some(hasFloat);
  return false;
}

/** A JSON file parsed with `schema`, or null with issues. */
function readJson<S extends z.ZodType>(root: string, rel: string, schema: S, issues: CatalogIssue[]): z.output<S> | null {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(join(root, rel), "utf8"));
  } catch (err) {
    issues.push(issue("CAT_SCHEMA", rel, `not JSON: ${(err as Error).message}`));
    return null;
  }
  if (hasFloat(value)) {
    issues.push(issue("CAT_SCHEMA", rel, "integers only (no floats in catalog content)"));
    return null;
  }
  return parseWith(schema, value, rel, issues);
}

function loadFixture(root: string, rel: string, issues: CatalogIssue[]): LoadedFixture {
  const bytes = readFileSync(join(root, rel));
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString("utf8"));
  } catch (err) {
    issues.push(issue("CAT_SCHEMA", rel, `not JSON: ${(err as Error).message}`));
  }
  if (value !== undefined && hasFloat(value)) issues.push(issue("CAT_SCHEMA", rel, "fixtures hold integers only (no floats in catalog content)"));
  return { path: rel, sha256: sha256Hex(bytes), envelope: parseWith(fixtureEnvelopeSchema, value, rel, issues) };
}

function emptyCatalog(root: string): LoadedCatalog {
  return {
    root, manifest: null, vocabulary: null, producers: [], publisherHosts: [], packs: new Map(), controls: new Map(),
    controlFiles: new Map(), fixtures: new Map(), issues: []
  };
}

// The stored copy never leaves the loader. Freezing a Map would still allow set, delete and clear.
interface Shipped { readonly stamps: string[]; readonly catalog: LoadedCatalog; lockDigest?: string }
let shipped: Shipped | undefined;

/** Every file of a catalog folder, sorted. Throws when the folder cannot be read. */
function sortedFiles(root: string, issues: CatalogIssue[]): string[] {
  if (!lstatSync(root).isDirectory()) throw new Error("not a directory");
  return listFiles(root, root, issues).sort();
}

/** Capture the sorted paths and nanosecond file identities before reading any content. */
function fileStamps(root: string, files: string[]): string[] | undefined {
  const stamps: string[] = [];
  try {
    for (const file of files) {
      const stat = lstatSync(join(root, file), { bigint: true });
      if (!stat.isFile()) return undefined;
      stamps.push(`${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${file}`);
    }
    return stamps;
  } catch {
    return undefined; // No shortcut when metadata is unavailable. Try the normal read.
  }
}

const unchanged = (stored: Shipped | undefined, root: string, stamps: string[] | undefined): stored is Shipped =>
  stamps !== undefined && stored?.catalog.root === root && stamps.length === stored.stamps.length &&
  stamps.every((stamp, i) => stamp === stored.stamps[i]);

/**
 * The lock digest of the stored copy. Each call looks at every file, as a load does, and AMC calculates the digest once
 * until that look finds a change. Undefined when no copy of these files is stored, as with a pack that claims more than
 * experimental support.
 */
export function storedLockDigest(calculate: (cat: LoadedCatalog) => string): string | undefined {
  if (shipped === undefined) return undefined;
  const root = defaultCatalogRoot(), issues: CatalogIssue[] = [], files = sortedFiles(root, issues);
  if (issues.length > 0 || !unchanged(shipped, root, fileStamps(root, files))) return undefined;
  return shipped.lockDigest ??= calculate(shipped.catalog);
}

/** The catalog as written; compile, activation, the OSCAL export and A4 read it through loadAdmittedCatalog (P1-33). */
export function loadCatalog(opts: { root?: string } = {}): LoadedCatalog {
  const root = opts.root ?? defaultCatalogRoot();
  const cat = emptyCatalog(root);
  const { issues } = cat;
  const read = (rel: string) => parseYaml(readFileSync(join(root, rel), "utf8"), rel, issues);
  let files: string[];
  try {
    files = sortedFiles(root, issues);
  } catch (err) {
    if (opts.root === undefined) shipped = undefined;
    issues.push(issue("CAT_SCHEMA", ".", `catalog root ${root} cannot be read: ${(err as Error).message}`));
    return cat;
  }
  const stamps = opts.root === undefined && issues.length === 0 ? fileStamps(root, files) : undefined;
  if (unchanged(shipped, root, stamps)) return structuredClone(shipped.catalog);
  if (opts.root === undefined) shipped = undefined;
  const present = new Set(files);
  for (const required of ["catalog.yaml", "vocabulary.yaml", "producers.yaml", "publisher-hosts.yaml"]) {
    if (!present.has(required)) issues.push(issue("CAT_SCHEMA", required, "required catalog file is missing"));
  }

  for (const rel of files) {
    const parts = rel.split("/");
    if (parts.length === 1 && TOP_FILES.has(rel)) {
      if (rel === "catalog.yaml") cat.manifest = parseWith(catalogManifestSchema, read(rel), rel, issues);
      else if (rel === "vocabulary.yaml") cat.vocabulary = parseWith(vocabularySchema, read(rel), rel, issues);
      else if (rel === "producers.yaml") cat.producers = parseWith(producersFileSchema, read(rel), rel, issues)?.producers ?? [];
      else if (rel === "publisher-hosts.yaml") cat.publisherHosts = parseWith(publisherHostsSchema, read(rel), rel, issues)?.hosts.map((h) => h.host) ?? [];
    } else if (GOVERNANCE.test(rel) || ADMISSION.test(rel)) {
      continue;
    } else if (rel === "profiles/cross-station.json") {
      cat.crossStationProfiles = readJson(root, rel, crossStationProfilesSchema, issues) ?? [];
    } else if (parts.length === 2 && parts[0] === "registers" && rel.endsWith(".json")) {
      const register = readJson(root, rel, registerFileSchema, issues);
      if (register && parts[1] !== `${register.id}.json`) issues.push(issue("CAT_SCHEMA", rel, `file name must be ${register.id}.json`, "id"));
      else if (register) (cat.registers ??= new Map()).set(register.id, register);
    } else if (parts.length === 3 && parts[0] === "jurisdictions" && parts[2] === "profiles.json") {
      const profiles = readJson(root, rel, jurisdictionProfilesSchema, issues);
      if (profiles) (cat.jurisdictionProfiles ??= new Map()).set(parts[1] as string, profiles);
    } else if (parts.length === 2 && parts[0] === "questionnaires" && rel.endsWith(".yaml")) {
      const questionnaire = parseWith(questionnaireSchema, read(rel), rel, issues);
      if (questionnaire && parts[1] !== `${questionnaire.id}.yaml`) issues.push(issue("CAT_SCHEMA", rel, `file name must be ${questionnaire.id}.yaml`, "id"));
      else if (questionnaire) (cat.questionnaires ??= new Map()).set(questionnaire.id, questionnaire);
    } else if (rel === "bindings/policy-packs.yaml") {
      cat.policyPackBindings = parseWith(policyPackBindingMapSchema, read(rel), rel, issues) ?? undefined;
    } else if (parts.length === 3 && parts[0] === "layers" && parts[2] === "pack.yaml") {
      const manifest = parseWith(packManifestSchema, read(rel), rel, issues);
      if (!manifest) continue;
      if (cat.packs.has(manifest.id)) issues.push(issue("CAT_DUPLICATE_ID", rel, `pack id ${manifest.id} is also declared in ${cat.packs.get(manifest.id)?.file}`));
      else cat.packs.set(manifest.id, { dir: parts[1] as string, file: rel, manifest });
    } else if (parts.length === 4 && parts[0] === "layers" && parts[2] === "controls" && rel.endsWith(".yaml")) {
      const record = parseWith(controlRecordSchema, read(rel), rel, issues);
      if (!record) continue;
      if (parts[3] !== `${record.id}.yaml`) issues.push(issue("CAT_SCHEMA", rel, `file name must be ${record.id}.yaml`, "id", record.id));
      const other = cat.controlFiles.get(record.id);
      if (other) issues.push(issue("CAT_DUPLICATE_ID", rel, `control id ${record.id} is also declared in ${other}`, "id", record.id));
      else {
        cat.controls.set(record.id, record);
        cat.controlFiles.set(record.id, rel);
      }
    } else if (parts.length === 4 && parts[0] === "fixtures" && (parts[2] === "positive" || parts[2] === "negative") && rel.endsWith(".json")) {
      cat.fixtures.set(parts.slice(1).join("/"), loadFixture(root, rel, issues));
    } else {
      issues.push(issue("CAT_STRAY_FILE", rel, "outside the documented catalog tree (docs/catalog/CONTROL_RECORD.md)"));
    }
  }
  // The admission gate needs two independent reads for every reviewed or qualified claim.
  if (stamps && issues.length === 0 && [...cat.packs.values()].every(({ manifest }) =>
    manifest.support === "experimental" || manifest.support === "retired")) {
    shipped = { stamps, catalog: structuredClone(cat) };
  }
  return cat;
}
