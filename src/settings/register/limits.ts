import { MOST_STEPS, USUAL_STEPS } from "../../agent/answerSteps.js";
import type { Setting } from "../settingTypes.js";

export const LIMIT_SETTINGS = {
  "chat.steps": {
    group: "chat", title: "Steps for one answer",
    help: "One step is one request to the AI, for example to read a file. At this number AMC stops, and you can press Go on.",
    careful: "More steps can cost more when you pay an AI by use.",
    find: "steps limit maximum turns long answer task", chat: true, takesEffect: "chat",
    control: { kind: "number", min: 1, max: MOST_STEPS, default: USUAL_STEPS }
  }
} as const satisfies Record<string, Setting>;
