import { houseChanged } from "../org/houseEvents.js";
import { readFileSync } from "node:fs";
import YAML from "yaml";
import { z } from "zod";
import { budgetsPath, budgetsSchema, captureBudgetsPublication, verifyBudgetsConfigSignature, type BudgetsConfig } from "../budgets/budgets.js";
import { sha256Hex } from "../utils/hash.js";
import { writeStudioAuditEvent } from "./studioAudit.js";

const apply = z.strictObject({ config: budgetsSchema, expectedDigest: z.string().regex(/^[a-f0-9]{64}$/).optional() });
type Difference = { field: string; oldValue: unknown; newValue: unknown };
type Reply = { status: number; body: Record<string, unknown> };

function fields(oldValue: unknown, newValue: unknown, field = ""): Difference[] {
  if (oldValue === newValue) return [];
  const record = (item: unknown): item is Record<string, unknown> => typeof item === "object" && item !== null;
  if (record(oldValue) || record(newValue)) {
    const left = record(oldValue) ? oldValue : {}, right = record(newValue) ? newValue : {};
    return [...new Set([...Object.keys(left), ...Object.keys(right)])].flatMap(key =>
      fields(Object.hasOwn(left, key) ? left[key] : undefined, Object.hasOwn(right, key) ? right[key] : undefined, field ? field + "." + key : key));
  }
  // The record needs the numbers. Price-list sources and endpoints can contain private text.
  const value = (item: unknown) => typeof item === "string" && /\.(source|endpoint)$/.test(field) ? { digest: sha256Hex(item) } : item ?? null;
  return [{ field, oldValue: value(oldValue), newValue: value(newValue) }];
}

function parse(bytes: Buffer): BudgetsConfig {
  return budgetsSchema.parse(YAML.parse(bytes.toString("utf8")) as unknown);
}

export function readLimits(workspace: string): { config: BudgetsConfig; digest: string | null } {
  const bytes = readFileSync(budgetsPath(workspace));
  return { config: parse(bytes), digest: verifyBudgetsConfigSignature(workspace, bytes).valid ? sha256Hex(bytes) : null };
}

const stale = { status: 409, body: { code: "LIMITS_CHANGED", error: "It changed while you were reading. Open it again." } };

export async function saveLimits(workspace: string, writer: ReturnType<typeof captureBudgetsPublication>, input: unknown,
  actor: { userId: string | null; username: string | null }): Promise<Reply> {
  const checked = apply.safeParse(input);
  if (!checked.success) {
    const message = checked.error.issues.map(issue => issue.path.join(".") + ": " + issue.message).join("; ");
    return { status: 400, body: { error: "budgets config is invalid: " + message } };
  }
  const { config, expectedDigest } = checked.data;
  if (!writer.bytes || expectedDigest !== sha256Hex(writer.bytes) || !verifyBudgetsConfigSignature(workspace, writer.bytes).valid) return stale;
  const changed = fields(parse(writer.bytes), config);
  const bytes = Buffer.from(YAML.stringify(config)), digest = sha256Hex(bytes);
  try {
    const prepared = await writer.prepareAsync(bytes);
    let auditEventId: string | undefined;
    const { configPath: path } = prepared.publish({ afterPublish: () => {
      auditEventId = writeStudioAuditEvent({ workspace, auditType: "CONSOLE_BUDGETS_UPDATED", severity: "LOW",
        payload: { path: prepared.path, username: actor.username, userId: actor.userId, expectedDigest, digest, changed } }).eventId;
    } });
    houseChanged(workspace, "HOUSE_RULES_CHANGED");
    return { status: 200, body: { path, changed, digest, auditEventId } };
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("signed pair inputs or destinations changed")) return stale;
    throw error;
  }
}
