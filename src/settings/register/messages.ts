import type { Setting } from "../settingTypes.js";

export const MESSAGE_SETTINGS = {
  "messages.answer-ready": {
    group: "messages", title: "Tell me when an answer is ready",
    help: "Your browser shows a notice. A page of AMC must stay open in it.",
    find: "notification notice alert done finished complete desktop", page: true, takesEffect: "now",
    control: { kind: "choice", values: { never: "Never", away: "When I am away", always: "Always" }, default: "away" }
  },
  "messages.needs-me": {
    group: "messages", title: "Tell me when an agent needs me",
    help: "Your browser shows a notice when an agent waits for your yes or no and no page of AMC is in front.",
    find: "notification notice alert approval permission waiting request", page: true, takesEffect: "now",
    control: { kind: "switch", default: true }
  },
  "messages.show-names": {
    group: "messages", title: "Show the name of the chat",
    help: "Only a name that you gave the chat. What you wrote and what the AI answered never stands in a notice.",
    careful: "Your computer keeps notices in a list. Others can read them there.",
    find: "notification notice title private hide", page: true, takesEffect: "now",
    control: { kind: "switch", default: false }
  }
} as const satisfies Record<string, Setting>;
