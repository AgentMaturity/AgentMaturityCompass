import { helpReport } from "../../doctor/helpReport.js";
import { runDoctorRules } from "../../doctor/doctorRules.js";
import { doctorNeeds } from "../../doctor/doctorWords.js";
import type { ChatCommand } from "./command.js";

/** AMC about itself, without leaving the chat. None of these goes to the AI. */
export const doctor: ChatCommand = {
  name: "doctor",
  group: "see",
  whileWorking: true,
  description: "Check this AMC and say what is wrong",
  run: async (_, chat) => {
    chat.say("Checking this AMC…");
    const { checks } = await runDoctorRules(chat.workspace), needs = doctorNeeds(checks);
    if (needs.length === 0) return chat.say(`${checks.length} checks finished. None need a look.`);
    for (const { says, run } of needs) {
      chat.say(`- ${says}`);
      if (run) chat.log(`    ${run}`);
    }
    chat.say("Type a command in another terminal window, in this folder.");
  }
};

export const bug: ChatCommand = {
  name: "bug",
  also: ["feedback"],
  group: "see",
  whileWorking: true,
  description: "Make a report for somebody who helps",
  run: async (_, chat) => {
    chat.log(await helpReport(chat.workspace));
    chat.say("Read it before you give it to somebody. AMC sends it nowhere. To keep it as a file, type this in another window: amc doctor --report > report.txt");
  }
};

export const changelog: ChatCommand = {
  name: "changelog",
  also: ["release-notes"],
  group: "see",
  description: "Say what is new in this AMC",
  run: async (_, chat) => {
    const { code, stdout } = await chat.amc(["changelog"]);
    if (code !== 0) throw new Error("AMC could not read what is new. Type amc changelog in another window.");
    for (const line of stdout.trimEnd().split("\n")) chat.say(line);
  }
};
