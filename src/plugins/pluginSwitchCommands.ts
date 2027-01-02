import type { Command } from "commander";
import { cliInitiator } from "../approvals/approvalEngine.js";
import { personConfirms, type PersonCheck } from "../cli-skills-commands.js";
import { appendOpsAuditEvent } from "../ops/audit.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";
import { AGENT, asksPeople, nativeAddonMeant, planNativeSwitch, type SwitchDecision } from "./nativeSwitch.js";
import type { executePluginRequest } from "./pluginApi.js";

const writeRow = (auditType: string, payload: Record<string, unknown>): unknown =>
  appendOpsAuditEvent({ workspace: process.cwd(), auditType, severity: "MEDIUM", payload: { by: "terminal", username: null, ...payload } });

async function switchIt(decision: SwitchDecision, id: string, person: PersonCheck): Promise<void> {
  const workspace = process.cwd(), name = escapeTerminalControls(id), addon = nativeAddonMeant(workspace, id, decision), people = asksPeople(addon, decision);
  const refused = await person(workspace, decision, people ? `ask the people who approve to switch ${name} ${decision}` : `switch ${name} off`, `amc plugin ${decision}`);
  if (refused !== null) throw new Error(refused);
  let request = "";
  const { row, run } = planNativeSwitch(workspace, id, decision, cliInitiator(), addon.version, number => { request = number; });
  writeRow(row.auditType, row.payload);
  run();
  console.log(people ? `You asked to switch ${name} ${decision}. ${decision === "on" ? "" : "It brings rules or tests, so other people decide. "}Look at it with: amc approvals show ${request} --agent ${AGENT}\nWhen enough people said yes: amc plugin execute --approval-request ${request}`
    : `${name} is off. AMC loads nothing of it. An older version of AMC would use it again.`);
}

/** The row for a switch that people agreed to and somebody finished in the terminal. */
export function recordSwitch({ action, pluginId, version }: Pick<ReturnType<typeof executePluginRequest>, "action" | "pluginId" | "version">, approvalRequestId: string): void {
  if (action === "off" || action === "on") writeRow("ADDON_DECIDED", { kind: "amc-addon", decision: action, pluginId, version, approvalRequestId });
}

export function registerPluginSwitchCommands(plugin: Command, person: PersonCheck = personConfirms): void {
  for (const [decision, words] of [["off", "Switch an add-on for AMC off and keep it; one that brings rules or tests needs approval"], ["on", "Ask to switch an add-on for AMC on again (requires approval, as an install does)"]] as const) {
    plugin.command(`${decision} <name>`).description(words).action(async (name: string) => {
      await switchIt(decision, name, person).catch((error: unknown) => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
    });
  }
}
