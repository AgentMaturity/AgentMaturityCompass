// Private reference drill only. Transfer the control history for /data/amc outside the workspace bundle.
// The pod validates both ends. No volume tar extraction and no checkpoint contents in the run receipt.
import { createHash } from "node:crypto";
import { fullname, kubectl } from "./lib.mjs";

export const checkpointProgram = String.raw`
const fs = require("node:fs"), path = require("node:path");
const root = process.env.AMC_CONTROL_CHECKPOINT_DIR;
if (!root || path.basename(root) !== "control-checkpoints") throw Error("Missing checkpoint mount");
const home = path.dirname(root);
const hash = require("node:crypto").createHash("sha256").update("/data/amc").digest("hex");
const layouts = [["control-checkpoints", hash]];
for (const parts of [hash.match(/.{1,3}/g), [...hash]]) {
  layouts.push(["control-checkpoints", "shards", ...parts], ["control-checkpoints.shards", ...parts]);
}
function directory(parts, create) {
  let dir = home;
  for (const segment of parts) {
    if (!/^[A-Za-z0-9_.-]{1,255}$/.test(segment) || ["..","."].includes(segment)) throw Error("Invalid checkpoint name");
    dir = path.join(dir, segment);
    if (create && !fs.existsSync(dir)) fs.mkdirSync(dir, {mode:0o700});
    const stat = fs.lstatSync(dir, {throwIfNoEntry:false});
    if (!stat) return null;
    if (!stat.isDirectory()) throw Error("Unsafe checkpoint directory");
  }
  return dir;
}
const limit = 32 * 1024 * 1024;
if (process.argv[1] === "capture") {
  let total = 0;
  const records = [];
  function collect(parts, depth) {
    if (depth > 8) throw Error("Unexpected checkpoint nesting");
    const dir = directory(parts, false);
    if (!dir) return;
    for (const name of fs.readdirSync(dir).sort()) {
      const file = path.join(dir, name), stat = fs.lstatSync(file);
      if (stat.isDirectory()) { collect([...parts, name], depth + 1); continue; }
      if (!stat.isFile() || stat.nlink !== 1 || (total += stat.size) > limit) throw Error("Invalid or oversized checkpoint archive");
      const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      try {
        const opened = fs.fstatSync(fd);
        if (stat.ino !== opened.ino || stat.dev !== opened.dev || stat.size !== opened.size) throw Error("Changed checkpoint");
        records.push([[...parts,name], fs.readFileSync(fd).toString("base64")]);
      } finally { fs.closeSync(fd); }
    }
  }
  for (const layout of layouts) collect(layout, 0);
  process.stdout.write(JSON.stringify(records));
} else if (process.argv[1] === "restore") {
  const records = JSON.parse(fs.readFileSync(0, "utf8"));
  for (const [parts, contents] of records) {
    if (!Array.isArray(parts) || !parts.every(name => typeof name === "string" && /^[A-Za-z0-9_.-]{1,255}$/.test(name) && name !== "." && name !== "..")
      || !layouts.some(prefix => parts.length > prefix.length && prefix.every((name, i) => parts[i] === name)))
      throw Error("Wrong checkpoint address");
    const parent = directory(parts.slice(0, -1), true);
    fs.writeFileSync(path.join(parent, parts.at(-1)), Buffer.from(contents, "base64"), {flag:"wx", mode:0o600});
  }
} else throw Error("Unknown checkpoint operation");
`;

export function captureControls(ctx, namespace = ctx.namespace, pod = null) {
  const result = kubectl(ctx, ["exec", pod ?? `deploy/${fullname(ctx)}`, "-c", pod ? "tool" : "amc-studio", "--",
    "node", "-e", checkpointProgram, "capture"], { namespace, quiet: true, binary: true });
  if (result.status !== 0) return null;
  try {
    const entries = JSON.parse(result.stdout.toString("utf8"));
    if (!Array.isArray(entries)) return null;
    return { bytes: result.stdout, count: entries.length, digest: createHash("sha256").update(result.stdout).digest("hex") };
  } catch { return null; }
}

export function restoreControls(ctx, namespace, pod, archive) {
  if (!archive || !(archive.count > 0)) return false;
  const copied = kubectl(ctx, ["exec", "-i", pod, "-c", "tool", "--", "node", "-e", checkpointProgram, "restore"],
    { namespace, quiet: true, input: archive.bytes });
  return copied.status === 0 && captureControls(ctx, namespace, pod)?.digest === archive.digest;
}
