/** Plain words for `amc explain <word>` and for `amc help <word>`: what a word of AMC means, and the guide that goes on. */

const GUIDES = "https://agentmaturity.co/docs/read/";

/** The names of a word, the first one being the one it is shown under; what it means; the guide in docs/. */
const WORDS: ReadonlyArray<readonly [names: string, text: string, guide: string]> = [
  ["account, owner, role, user", "Your name and password in AMC. The first account is the owner, who may change rules and invite people. Make it with: amc account", "RBAC"],
  ["agent", "An AI with one job, its own rules and its own record.", "BUILD_AN_AGENT"],
  ["approval, approve, approver", "AMC asks a person before a step. For bigger steps a rule can ask for a yes from two people.", "APPROVALS"],
  ["backup, copy", "A locked copy of what AMC keeps for this folder. Your own files are not in it. Make one with: amc backup create", "BACKUPS"],
  ["bundle", "One scored run and its evidence in one file (.amcbundle), so that somebody else can check it.", "STANDALONE_VERIFIER"],
  ["case file, binder, audit, auditor", "One file for somebody who checks your agent. It names what is missing too.", "SHOW_AN_AUDITOR"],
  ["chat", "Your questions and the answers of an AI, one after the other. Start one with: amc chat", "CHAT_WITH_AN_AI"],
  ["commands, command, shell", "What an AI can start in a terminal, for example your tests. In a new folder commands are off.", "WORK_IN_A_FOLDER"],
  ["evidence, evidence tier", "What AMC goes by when it scores an agent. A record that AMC wrote itself counts more than what somebody says.", "EVIDENCE_TRUST"],
  ["fence, sandbox", "The wall around a command. The command can change this folder and cannot reach the internet, unless an owner allows a site. On Windows there is no fence yet.", "SANDBOX"],
  ["fingerprint, pin, monitor key", "The number of the key that signs the records of this folder. Say yes to it once with: amc trust pin-monitor", "CHECK_RECORDS"],
  ["freeze, stop", "It holds back every change of an agent until a person opens the work again.", "GIVE_RULES"],
  ["gate", "A point where work waits until the right people say yes, or until a check passes.", "A4_FORGE"],
  ["helper, subagent, delegate", "A second AI that an AI sends out, for example to search in your files. It only reads, unless you allow more.", "HELPERS"],
  ["hook", "A small program of your own that AMC starts at a certain moment, for example before each change.", "NATIVE_HOOKS"],
  ["key, api key, credential", "The secret that opens an AI company for you. You pay the company for what you use. Save it with: amc credentials set <name>", "CONNECT_AIS_AND_TOOLS"],
  ["ledger", "The list of records of this folder, in .amc/. Each row holds on to the one before it, so a changed row is noticed.", "CHECK_RECORDS"],
  ["level, score, maturity, l0, l1, l2, l3, l4, l5", "How much evidence there is that an agent works as it should, from 0 to 5. Your own answer reaches at most level 1. A level does not certify the agent.", "AFTER_FIRST_SCORE"],
  ["limit, limits, budget", "How many questions, tokens and changes an agent may use in a day.", "BUDGETS"],
  ["model, ai, provider", "The AI that answers, and the company or program that runs it. See yours with: amc models list", "CONNECT_AIS_AND_TOOLS"],
  ["pack, industry pack", "Questions or tests for one field. AI drafted the Industry Packs, and no expert has checked them.", "DOMAIN_PACKS"],
  ["passphrase", "The secret that opens the keys of this folder. AMC can make one for you and keep it. Never share it.", "VAULT"],
  ["passport", "A signed summary of an agent's results (.amcpass). You sign it about your own agent, so it does not show that the numbers are right.", "AGENT_PASSPORT"],
  ["receipt", "A small signed record that AMC writes when it accepts or decides something.", "RECEIPTS"],
  ["record, recorded", "What AMC wrote down about a step, and signed. Check your newest chat with: amc session check", "CHECK_RECORDS"],
  ["rule, rules, policy, permission, permissions", "What an AI may do by itself, what it asks first, and what it never does. See them with: amc rules show", "GIVE_RULES"],
  ["schedule", "A question that AMC asks an AI at set times. AMC has to be running then.", "HELPERS"],
  ["signature, sign, signed", "A mark that is made with a key. It shows which key made it and that nobody changed the record since. It does not show that an answer is right.", "CHECK_RECORDS"],
  ["skill", "Instructions that you keep and use again, for example how to write a letter.", "NATIVE_SKILLS"],
  ["station", "One of the seven groups of Industry Packs: health, wealth, education, mobility, technology, environment and governance.", "DOMAIN_PACKS"],
  ["studio, console", "AMC in your browser. Open it with: amc up", "CONSOLE"],
  ["token", "A piece of a word. AI companies count and charge in tokens.", "BUDGETS"],
  ["tool program, tool, tools, mcp, server", "A program that gives an AI more tools, for example your calendar. Add one with: amc mcp add", "CONNECT_AIS_AND_TOOLS"],
  ["trust", "Your yes that a folder may tell an AI what to do and start its own programs. Give it with: amc trust workspace", "WORKSPACE_TRUST"],
  ["vault", "A locked file in .amc/ that holds the keys AMC signs with.", "VAULT"],
  ["workspace, folder", "The folder where AMC works. What AMC keeps for it lies in .amc/.", "WORK_IN_A_FOLDER"]
];

const plain = (word: string): string => word.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const first = (names: string): string => names.split(", ")[0]!;

/** Prints what a word means and its guide. False when AMC has no such word. */
export function sayWord(typed: string, json = false): boolean {
  const word = plain(typed), singular = word.replace(/s$/, "");
  const found = WORDS.find(([names]) => names.split(", ").some((name) => name === word || name === singular));
  if (!found) return false;
  const name = first(found[0]), text = found[1], guide = `${GUIDES}${found[2]}.html`;
  console.log(json ? JSON.stringify({ word: name, text, guide }, null, 2) : `${name[0]!.toUpperCase()}${name.slice(1)}\n  ${text}\n  Guide: ${guide}`);
  return true;
}

/** `amc explain <word>`: true when that was the whole answer, false when the person named a question of the score. */
export function saidInstead(typed: string, json: boolean): boolean {
  if (/^amc-/i.test(typed.trim())) return false;
  if (sayWord(typed, json)) return true;
  const list = `AMC can explain these words:\n  ${WORDS.map(([names]) => first(names)).join(", ")}\n`
    + "Type for example: amc explain fence\nFor a question of the score, type its number: amc explain AMC-2.1";
  if (typed === "") { console.log(json ? JSON.stringify(WORDS.map(([names]) => first(names))) : list); return true; }
  console.error(`AMC has no word “${typed}” in its list.\n${list}`);
  process.exitCode = 1;
  return true;
}
