/**
 * What each rule of the organisation floor means, in one sentence for somebody who knows no setting by its name. The page
 * "Rules of your organisation" shows them (src/console/assets/preferences/parts/organisation.js); `amc managed show` prints
 * the settings themselves. Every setting of the floor has its line here, keyed as in managedReport.ts.
 */
import { EFFORT_WORDS } from "../llm/highestEffort.js";
import { isSettingId, SETTINGS } from "../settings/register.js";
import type { ActionClass } from "../types.js";
import { companyName, mainAi } from "../you/aboutYouCompanies.js";
import type { ManagedFloor } from "./managedPolicy.js";

type Section<K extends keyof ManagedFloor> = NonNullable<ManagedFloor[K]>;

export const and = (words: readonly string[]): string => new Intl.ListFormat("en", { type: "conjunction" }).format(words);
const upper = (words: string): string => words[0]!.toUpperCase() + words.slice(1);

export const DOING: Readonly<Record<ActionClass, string>> = { READ_ONLY: "reading", WRITE_LOW: "saving or changing a file", WRITE_HIGH: "sending, deleting or running a command",
  DEPLOY: "going live", SECURITY: "changing security settings or keys", FINANCIAL: "moving money", NETWORK_EXTERNAL: "reaching outside this computer",
  DATA_EXPORT: "taking data out", IDENTITY: "changing who has access" };
const doing = (kind: string): string => DOING[kind as ActionClass] ?? kind;
const doings = (kinds: readonly string[]): string => and(kinds.map(doing));

export const TOOL: Readonly<Record<string, string>> = { "fs.read": "reading files", "fs.write": "writing files", "fs.edit": "changing files", apply_patch: "changing files by a patch",
  ls: "listing files", glob: "finding files", grep: "searching in files", bash: "running commands", web_fetch: "opening web pages", web_search: "searching the web",
  ask_user: "asking you a question", todo: "keeping a list of its steps", plan: "writing a plan", plan_exit: "handing over a plan", "skill.load": "reading a skill",
  tool_search: "looking for a tool", memory_search: "searching what AMC remembers", amc_look: "looking at what AMC knows about the agent", folder_read: "reading another folder", job_start: "running commands in the background", terminal_open: "opening a terminal",
  delegate: "handing work to helpers", workflow: "running several helpers" };
/** A tool in words, and its name where AMC has no words for it. */
export const toolWords = (names: readonly string[]): string => and(names.map((name) => TOOL[name] ?? name.replace(/^mcp:([^/]+)\/(.+)$/, "$2 from $1").replace(/^toolhub:/, "")));

function ais(allow: NonNullable<Section<"models">["allow"]>): string {
  // Two names of one AI, such as OpenAI's two ways, are one AI for a reader.
  const words = new Set(allow.map(({ provider, models }) => `${companyName(mainAi(provider))} (${models.join(", ")})`));
  return allow.length === 0 ? "No AI may be used." : `Only these AIs may be used: ${[...words].join("; ")}.`;
}

export const SIGNED: Readonly<Record<string, string>> = { "approval:version": "a new version of a project", "approval:subject-erasure": "deleting what AMC holds about a person",
  "validation-package": "a package for an audit", "record-digest": "a record" };

const KEPT: Readonly<Record<string, string>> = { evidence_events: "records", payloads: "the contents of requests and answers", receipts: "receipts", logs: "logs" };

const TRUST: Readonly<Record<NonNullable<Section<"actionPolicy">["requireTrustTierAtLeast"]>, string>> = { SELF_REPORTED: "records of its work, also its own", ATTESTED: "records that somebody signed for",
  OBSERVED: "records that AMC made itself", OBSERVED_HARDENED: "records that AMC made itself in a closed set-up" };

function onItsOwn({ requireRunIntegrityAtLeast, requireTrustTierAtLeast, minEffectiveQuestionLevels, requireAssurancePacks }: Section<"actionPolicy">): string {
  const questions = Object.keys(minEffectiveQuestionLevels ?? {}).length, checks = Object.keys(requireAssurancePacks ?? {}).length;
  const needs = [requireRunIntegrityAtLeast !== undefined && `a record that is whole to ${Math.round(requireRunIntegrityAtLeast * 100)} percent`, requireTrustTierAtLeast && TRUST[requireTrustTierAtLeast],
    questions > 0 && `a high enough level in ${questions === 1 ? "one question" : `${questions} questions`}`, checks > 0 && `${checks === 1 ? "one passed check" : `${checks} passed checks`} of its safety`];
  return `Before an agent may act on its own it needs ${and(needs.filter((one): one is string => Boolean(one))) || "what the workspace asks for"}.`;
}

function quorum({ minApprovals, requireDistinctUsersFor, maxTtlMinutes }: Section<"approvalQuorum">): string {
  const yes = Object.entries(minApprovals ?? {}).map(([kind, count]) => `${upper(doing(kind))} needs ${count === 1 ? "one yes" : `${count} yeses`}.`);
  return [...yes, requireDistinctUsersFor?.length && `For ${doings(requireDistinctUsersFor)}, each yes comes from another person.`,
    maxTtlMinutes !== undefined && `A request waits at most ${maxTtlMinutes === 1 ? "one minute" : `${maxTtlMinutes} minutes`}.`].filter(Boolean).join(" ") || "Requests follow the rules of the workspace.";
}

type Sentence = (value: never) => string;
const say = <T>(sentence: (value: T) => string): Sentence => sentence;
const whether = (yes: string, no: string): Sentence => say<boolean>((value) => value ? yes : no);

/** One sentence for each setting of the floor. The value is the one that the row of the report holds. */
const MANAGED_WORDS: Readonly<Record<string, Sentence>> = {
  "message.text": say<string>((text) => text),
  "message.contact": say<string>((contact) => `Ask ${contact}`),
  "tools.deny": say<string[]>((names) => names.length === 0 ? "No tool is forbidden by name." : `Not allowed to an AI: ${toolWords(names)}.`),
  "tools.allowOnly": say<string[]>((names) => names.length === 0 ? "An AI may use no tool." : `Allowed to an AI, and nothing else: ${toolWords(names)}.`),
  "tools.shellEgress": whether("Commands may use the sites that this workspace allows.", "Commands may not use the network."),
  "tools.shellEgressHosts": say<string[]>((hosts) => hosts.length === 0 ? "Commands may reach no site." : `Commands may reach at most these sites: ${and(hosts)}.`),
  "execute.denyClasses": say<string[]>((kinds) => kinds.length === 0 ? "No kind of work is forbidden." : `AMC refuses this to every AI: ${doings(kinds)}.`),
  "approvals.requiredClasses": say<string[]>((kinds) => kinds.length === 0 ? "No kind of work needs a yes because of the organisation." : `A person has to say yes first: ${doings(kinds)}.`),
  "models.allow": say(ais),
  "models.nonModelPaths": say<string[]>((paths) => paths.length === 0 ? "Programs may ask these AI companies only for answers." : `Beside answers, programs may ask these AI companies only for: ${paths.join(", ")}.`),
  "models.proxyTraffic": say<NonNullable<Section<"models">["proxyTraffic"]>>((mode) => mode === "refuse-all" ? "Programs may not use the web through AMC." : "Programs may not reach AI companies past these rules through AMC."),
  "thinking.highest": say<Section<"thinking">["highest"]>((level) => `No AI is asked to think harder than "${EFFORT_WORDS[level]}".`),
  "shell.allowUnconfined": whether("Who starts AMC may let commands run outside the fence.", "Commands run only inside the fence."),
  "extensions.workspaceCommandHooks": whether("A folder may bring its own programs that check the work of an AI.", "Programs that a folder brings to check the work of an AI do not run."),
  "extensions.workspaceMcpServers": whether("An AI may use tools from other programs (MCP).", "An AI gets no tools from other programs (MCP)."),
  "extensions.onlyMcpServers": say<string[]>((servers) => servers.length === 0 ? "An AI gets no tools from other programs (MCP)." : `An AI gets tools from other programs (MCP) only from: ${and(servers)}.`),
  "extensions.unreviewedSkills": whether("Skills may be used without a signature.", "Only signed skills may be used."),
  "extensions.mcpSampling": whether("Tools from other programs (MCP) may ask an AI too, after a person said yes.", "Tools from other programs (MCP) may not ask an AI."),
  "signing.required": whether("AMC signs every chat. Without signing no chat starts.", "The organisation does not ask for signing."),
  "folderTrust.requirePersonConsent": whether("A person has to trust a folder before an AI works in it.", "The organisation does not ask a person to trust each folder."),
  "esign.requireSelectors": say<string[]>((selectors) => selectors.length === 0 ? "The organisation asks for no signature by a person."
    : `A person has to sign for this with their password: ${and(selectors.map((one) => SIGNED[one] ?? doing(one.replace("approval:class:", ""))))}.`),
  "residency.rules": say<string[]>((ids) => `Protected data may go only to the places that ${ids.length === 1 ? "this rule allows" : "these rules allow"}: ${and(ids)}.`),
  "firewall.mode": say<Section<"firewall">["mode"]>((mode) => `The checks of what goes in and out are always on, and ${{ observe: "at least write down", warn: "at least warn about", block: "stop" }[mode]} what they find dangerous.`),
  "sessions.startAuthentication": say<"full">(() => "AMC checks all earlier records each time a chat starts. A start can take longer."),
  "person.aboutYou": whether("What you told AMC about yourself may also go to an AI in a project under strict rules.", "No AI is told what you told AMC about yourself."),
  "person.settings": say<Record<string, unknown>>((values) => { const titles = Object.keys(values).flatMap((id) => isSettingId(id) ? [SETTINGS[id].title] : []);
    return titles.length === 0 ? "No setting of yours is fixed." : `Nobody here can change: ${and(titles)}.`; }),
  "person.startSettings": say<Record<string, unknown>>((values) => { const titles = Object.keys(values).flatMap((id) => isSettingId(id) ? [SETTINGS[id].title] : []);
    return titles.length === 0 ? "The organisation chose no setting to begin with." : `The organisation chose what these settings begin with, and you can change them: ${and(titles)}.`; }),
  "person.textForEveryAi": say<string>(() => "Every AI here gets a text of your organisation before anything else. You can read it on the page \"What this folder tells the AI\"."),
  requiredHooks: say<string[]>((hooks) => `These programs of your organisation check what an AI wants to do, and can refuse it: ${and([...new Set(hooks.map((hook) => hook.replace(/^\w+: /, "")))])}.`),
  "issuance.requireHeadAnchor": whether("Reports for others are made only when AMC can compare the end of the records with a copy kept elsewhere.", "Reports for others need no copy of the end of the records."),
  "issuance.requireSealCheck": whether("Reports for others are made only when the seals of the records were checked.", "Reports for others need no check of the seals."),
  actionPolicy: say(onItsOwn),
  approvalQuorum: say(quorum),
  "retention.minimumDays": say<Record<string, number>>((days) => `AMC keeps ${and(Object.entries(days).map(([kind, count]) => `${KEPT[kind] ?? kind} for at least ${count === 1 ? "a day" : `${count} days`}`)) || "everything as long as the workspace says"}.`)
};

/** For a rule that rests on files which the workspace signs itself. */
export const HONEST_NOTE = "This holds as long as nobody changes the signed files of this folder.";

export const managedSentence = (setting: string, value: unknown): string => (MANAGED_WORDS[setting] as ((value: unknown) => string) | undefined)?.(value) ?? setting;
