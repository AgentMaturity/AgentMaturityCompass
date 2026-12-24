import { resolve, sep } from "node:path";
import { posix } from "node:path";
import semver from "semver";
import { z } from "zod";

const PLUGIN_ID_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,126}[A-Za-z0-9])?$/;

export const pluginIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(
    PLUGIN_ID_PATTERN,
    "plugin id must be one safe path segment containing only letters, numbers, dot, underscore, or hyphen",
  );

export const pluginVersionSchema = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => semver.valid(value) !== null, "plugin version must be valid SemVer");

/** Words that a maker or a place wrote, in one line and without signs that nobody can see: they stand on a page and in a terminal. */
export const makerWords = (text: string, most: number): string => text.replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ").trim().slice(0, most);

export const pluginArtifactPathSchema = z.string().min(1).max(512).superRefine((value, ctx) => {
  if (value.includes("\\") || value.includes("\0") || value.startsWith("/") || /^[A-Za-z]:/.test(value)) {
    ctx.addIssue({ code: "custom", message: "plugin artifact path must be a portable relative path" });
    return;
  }
  const normalized = posix.normalize(value);
  if (
    normalized !== value
    || normalized === "."
    || normalized === ".."
    || normalized.startsWith("../")
    || !normalized.startsWith("content/")
  ) {
    ctx.addIssue({ code: "custom", message: "plugin artifact path must remain under content/" });
  }
});

function assertPluginId(value: string): string {
  return pluginIdSchema.parse(value);
}

function assertPluginVersion(value: string): string {
  return pluginVersionSchema.parse(value);
}

export function resolvePluginInstallPath(params: {
  installedRoot: string;
  pluginId: string;
  version: string;
}): string {
  const root = resolve(params.installedRoot);
  const pluginId = assertPluginId(params.pluginId);
  const version = assertPluginVersion(params.version);
  const candidate = resolve(root, pluginId, version);
  if (!candidate.startsWith(`${root}${sep}`)) {
    throw new Error("unsafe plugin install path");
  }
  return candidate;
}
