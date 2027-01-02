/** `.amc/ops-policy.yaml`: which ways out are open, copies of the workspace, how long things stay, and tidying up. */
import { readFileSync } from "node:fs";
import YAML from "yaml";
import { z } from "zod";
import { configWeakenings } from "../../domains/operatingProfiles/operatingProfileActivation.js";
import { opsPolicyPath, opsPolicySchema, opsPolicySigPath, readVerifiedOpsPolicy, replaceOpsPolicyAsync, type OpsPolicy } from "../../ops/policy.js";
import { RegimeRetentionRefused } from "../../ops/retention/regimeRetention.js";
import { pathExists } from "../../utils/fs.js";
import { START_SETTINGS } from "../startSettings.js";
import { keeper } from "./keeper.js";

/** The signature itself was checked right before. */
const signedTime = (workspace: string): number | null =>
  z.object({ signedTs: z.number() }).safeParse(JSON.parse(readFileSync(opsPolicySigPath(workspace), "utf8"))).data?.signedTs ?? null;

export const opsKeeper = keeper<OpsPolicy>({
  file: ".amc/ops-policy.yaml", make: "amc ops init",
  settings: {
    "rules.private-chats": {
      at: "opsPolicy.retention.privateChats", group: "rules", title: "Private chats", pro: true, help: "Whether people may open a chat whose words AMC deletes when they end it.",
      find: "private incognito temporary chat delete history", takesEffect: "now", control: { kind: "switch", default: true }
    },
    "privacy.only-ais": {
      at: "opsPolicy.onlyAis", group: "privacy", title: "Reach only the AIs",
      help: "AMC refuses sites, tool programs on other computers, messages, traces, add-ons from an address and the look for a newer version.",
      careful: "Agents cannot search or open the web then. Programs that run on this computer, such as a tool program or Claude Code, can still go out on their own. A second signer and your own database for records also stay open.",
      find: "quiet offline internet web network block close leaves egress private", takesEffect: "now", control: { kind: "switch", default: false }
    },
    "ai.highest-thinking": {
      at: "opsPolicy.ais.highestThinking", group: "ai", title: "Highest level of thinking",
      help: "Nobody here can ask an AI to think harder than this. When nobody chooses a level, AMC asks for this one where the AI would think harder by itself.",
      careful: "AMC cannot limit how hard an AI thinks when it cannot set its level, for example with a ChatGPT plan. The list of allowed AIs decides whether such an AI may be used.",
      find: "effort thinking reasoning level limit maximum cost", pro: true, takesEffect: "now",
      control: { kind: "choice", values: { any: "Any level", low: "A little", medium: "Medium", high: "Hard", xhigh: "Very hard" }, default: "any" }
    },
    "ai.fast-way": {
      at: "opsPolicy.ais.fastWay", group: "ai", title: "Faster, for more money",
      help: "Some companies answer faster for two times the usual price or more. While this is on, a person can choose that for one chat.",
      find: "fast mode speed priority service tier price cost", pro: true, takesEffect: "now",
      control: { kind: "switch", default: true }
    },
    [START_SETTINGS]: {
      at: "opsPolicy.startSettings", group: "sets", title: "Suggested settings", pro: true,
      help: "Everybody who works here finds them as the set Usual here, sees each change, and decides.",
      find: "default start values team colleagues suggest share", takesEffect: "now", control: { kind: "map", most: 100, longest: 200, default: {} }
    },
    "records.copy-warning": {
      at: "opsPolicy.backups.maxBackupAgeDaysWarning", group: "records", title: "When a copy is too old",
      help: "AMC says so when the last copy of this workspace is older than this.", find: "backup copy old warning remind age", takesEffect: "now",
      control: { kind: "number", min: 1, max: 365, unit: "days", default: 7 }
    },
    "records.copy-locked": {
      at: "opsPolicy.backups.requireEncryptedBackups", group: "records", title: "Copies need a password",
      help: "AMC makes no copy that anybody could open.", careful: "Without the password nobody can open a copy, also not you.",
      find: "backup encrypted password lock passphrase", takesEffect: "now", control: { kind: "switch", default: true }
    },
    "records.words-days": {
      at: "opsPolicy.retention.prunePayloadsAfterDays", group: "records", title: "Keep the words",
      help: "When you tidy up, AMC removes the words of older chats and calls. What happened, when and by whom stays signed.",
      careful: "Nobody can read those words afterwards, and AMC cannot bring them back.", find: "retention delete old chats payload text history how long", pro: true, takesEffect: "now",
      control: { kind: "number", min: 1, max: 36500, unit: "days", default: 14 }
    },
    "records.archive-days": {
      at: "opsPolicy.retention.archivePayloadsAfterDays", group: "records", title: "Move records into the archive",
      help: "When you tidy up, older records go into signed archive files in this workspace. AMC never deletes an archive file.", find: "retention archive segment old records", pro: true, takesEffect: "now",
      control: { kind: "number", min: 1, max: 36500, unit: "days", default: 7 }
    },
    "records.checks-days": {
      at: "opsPolicy.retention.pruneGuardEventsAfterDays", group: "records", title: "Keep the notes of checks",
      help: "AMC notes each check before an agent acts. When you tidy up, it removes older notes. Leave this empty to keep them all.", find: "retention guard events delete", pro: true, takesEffect: "now",
      control: { kind: "number", min: 1, max: 36500, unit: "days", empty: "All of them", default: null }
    },
    "records.log-days": {
      at: "opsPolicy.maintenance.rotateLogsDays", group: "records", title: "Keep AMC's own logs",
      help: "When you tidy up, AMC removes older logs about itself. The records of your agents stay.", find: "log rotate days old files maintenance", pro: true, takesEffect: "now",
      control: { kind: "number", min: 1, max: 3650, unit: "days", default: 14 }
    },
    "records.log-size": {
      at: "opsPolicy.maintenance.maxLogFileMb", group: "records", title: "Largest log",
      help: "When you tidy up, AMC also removes logs about itself that are bigger.", find: "log rotate size megabyte maintenance", pro: true, takesEffect: "now",
      control: { kind: "number", min: 1, max: 1024, unit: "MB", default: 50 }
    }
  },
  read: workspace => {
    if (!pathExists(opsPolicyPath(workspace))) return null;
    const { bytes, sha256 } = readVerifiedOpsPolicy(workspace);
    return { bytes, digest: sha256, signedAt: signedTime(workspace) };
  },
  parse: bytes => {
    const { opsPolicy } = opsPolicySchema.parse(YAML.parse(bytes.toString("utf8")));
    return { opsPolicy: { startSettings: {}, ...opsPolicy, retention: { privateChats: true, ...opsPolicy.retention } } }; // where the owner said nothing
  },
  weakenings: configWeakenings.opsPolicy,
  sign: (workspace, bytes, seen, { checkOwner, note }) => replaceOpsPolicyAsync(workspace, bytes, seen, { beforePublish: checkOwner, signed: note }),
  refusal: error => error instanceof RegimeRetentionRefused ? `These settings do not meet a rule about how long records stay: ${error.violations.join("; ")}.` : null
});
