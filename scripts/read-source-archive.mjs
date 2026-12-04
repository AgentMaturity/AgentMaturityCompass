#!/usr/bin/env node
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const digest = /^[a-f0-9]{64}$/;

export async function readSourceArchive({ catalog, expect, source, object }) {
  if (!catalog || !digest.test(expect ?? "") || Boolean(source) === Boolean(object)) {
    throw new Error("Supply --catalog, --expect and exactly one of --source or --object.");
  }
  const path = await realpath(catalog);
  if ((await stat(path)).size > 16 * 1024 * 1024) throw new Error("Archive catalog exceeds 16 MiB.");
  const bytes = await readFile(path);
  if (sha256(bytes) !== expect) throw new Error("Archive catalog differs from the expected SHA-256.");
  const index = JSON.parse(bytes.toString("utf8"));
  if (index.schema !== "amc.private-evidence-archive/v1") throw new Error("Unsupported archive format.");
  if (source) {
    if (!/^source:OBS-[0-9]{3}$/.test(source)) throw new Error("Invalid source identifier.");
    const locators = Object.entries(index.locators).filter(([, id]) => id === source).map(([url]) => url).sort();
    if (!locators.length) throw new Error("Unknown source identifier.");
    return { source, locators };
  }
  if (!digest.test(object) || !index.objects.some((record) => record.sha256 === object)) {
    throw new Error("Object is absent from the verified catalog.");
  }
  const candidate = join(dirname(path), "objects", object);
  if ((await realpath(candidate)) !== candidate) throw new Error("Archive object path changed.");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(candidate)) hash.update(chunk);
  if (hash.digest("hex") !== object) throw new Error("Archived object differs from its content digest.");
  return { sha256: object, path: candidate };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const { values } = parseArgs({ options: Object.fromEntries(["catalog", "expect", "source", "object"].map(k => [k, {type:"string"}])) });
  console.log(JSON.stringify(await readSourceArchive(values), null, 2));
}
