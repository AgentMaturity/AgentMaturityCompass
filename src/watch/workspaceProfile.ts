import { resolve } from "node:path";
import { getMode } from "../mode/mode.js";
import { signedWorkspaceHistory } from "../storage/signedWorkspaceHistory.js";
import { sha256Hex } from "../utils/hash.js";
import {
  agentName, ProfileError, profileHistory, readSamples, sampleLimit, sensitivity, windowMs, type ProfileSample
} from "./profileInput.js";
import { describeWindow, type ProfileHistory } from "./profileReport.js";

const damaged = () => new ProfileError(409, "The signed sample history could not be verified. Restore a trusted copy before continuing.");

function history(workspace: string, agentId: string) {
  const at = { area: ["watch", "reported"], kind: sha256Hex(agentId), privateFiles: true };
  return signedWorkspaceHistory(workspace, at, "samples", input => {
    const value = profileHistory.parse(input);
    if (value.agentId !== agentId || value.samples.some((sample, i) =>
      sample.sequence !== value.accepted - value.samples.length + i + 1 ||
      sample.timestamp > value.updatedAt || (i > 0 && sample.timestamp < value.samples[i - 1]!.timestamp))) throw damaged();
    return value;
  }, damaged);
}

export function readProfile(workspace: string, agent: unknown) {
  const agentId = agentName(agent);
  const { value, hash } = history(workspace, agentId).read();
  return describeWindow(agentId, value, hash, Date.now());
}

async function update(workspace: string, agentId: string, events: ProfileSample[],
    level?: ProfileHistory["sensitivity"], revalidate?: () => boolean) {
  const root = resolve(workspace);
  const guard = () => {
    if (getMode(root) === "agent") throw new ProfileError(403, "Switch to owner mode before signing observations.");
    if (revalidate?.() === false) throw new ProfileError(403, "Permission to record samples changed.");
  };
  guard();
  const store = history(root, agentId);
  const snapshot = store.read(), prior = snapshot.value;
  const now = Date.now(), accepted = prior?.accepted ?? 0;
  if (prior && prior.updatedAt > now) throw new ProfileError(409, "Check the workspace clock before adding samples.");
  const recent = prior?.samples.filter(row => row.timestamp >= now - windowMs) ?? [];
  const combined = [...recent, ...events.map((sample, i) => ({ ...sample, timestamp: now, sequence: accepted + i + 1 }))];
  const latestRemoved = combined.at(-sampleLimit - 1)?.timestamp;
  const value: ProfileHistory = {
    id: "samples", format: "amc.reported-activity.v1", agentId, workspaceId: store.workspaceId, updatedAt: now,
    sensitivity: level ?? prior?.sensitivity ?? "medium", accepted: accepted + events.length,
    truncatedAt: latestRemoved ?? prior?.truncatedAt ?? null, samples: combined.slice(-sampleLimit)
  };
  try {
    const saved = await store.replace(snapshot, value, now, guard);
    return describeWindow(agentId, saved.value, saved.hash, now);
  } catch (error) {
    if (error instanceof ProfileError) throw error;
    throw new ProfileError(409, "Could not confirm the write. Check signing access and refresh the history before retrying.");
  }
}

export async function recordSamples(workspace: string, input: unknown, revalidate?: () => boolean) {
  const { agentId, events } = readSamples(input);
  const report = await update(workspace, agentId, events, undefined, revalidate);
  return { ...report, recorded: true, eventsAccepted: events.length,
    ...(events.length === 1 ? { eventType: events[0]!.eventType } : {}) };
}

export function setSensitivity(workspace: string, agent: string, input: string) {
  const level = sensitivity.safeParse(input);
  if (!level.success) throw new ProfileError(400, "Choose low, medium or high sensitivity.");
  return update(workspace, agentName(agent), [], level.data);
}
