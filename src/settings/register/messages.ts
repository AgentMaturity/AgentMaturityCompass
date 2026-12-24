import type { Setting } from "../settingTypes.js";

export const MESSAGE_SETTINGS = {
  "messages.answer-ready": {
    group: "messages", title: "Tell me when an answer is ready",
    help: "Your browser or the Mac app shows a notice. AMC must stay open there.",
    find: "notification notice alert done finished complete desktop", page: true, takesEffect: "now",
    control: { kind: "choice", values: { never: "Never", away: "When I am away", always: "Always" }, default: "away" }
  },
  "messages.needs-me": {
    group: "messages", title: "Tell me when an agent needs me",
    help: "Your browser or the Mac app shows a notice when an agent waits for your yes or no and AMC is not in front.",
    find: "notification notice alert approval permission waiting request", page: true, takesEffect: "now",
    control: { kind: "switch", default: true }
  },
  "messages.show-names": {
    group: "messages", title: "Show the name of the chat",
    help: "Only a name that you gave the chat. What you wrote and what the AI answered never stands in a notice.",
    careful: "Your computer keeps notices in a list. Others can read them there.",
    find: "notification notice title private hide", page: true, takesEffect: "now", pro: true,
    control: { kind: "switch", default: false }
  },
  "messages.progress": {
    group: "messages", title: "News during long work",
    help: "While an answer takes long and you are away, a notice says how long the AI works and how many steps it took. It names no file and no command, and no AI is asked for it. In quiet hours it does not come.",
    find: "progress status update long running task notification report steps", page: true, takesEffect: "now", pro: true,
    control: { kind: "choice", values: { never: "Never", "10m": "Every 10 minutes", "30m": "Every 30 minutes", "60m": "Every hour" }, default: "never" }
  },
  "messages.sound": {
    group: "messages", title: "A sound with each notice",
    help: "Your computer makes the sound. So its volume counts, and its silent mode.",
    find: "sound bell ring silent mute volume notification", page: true, takesEffect: "now", pro: true,
    control: { kind: "switch", default: false }
  },
  "messages.quiet": {
    group: "messages", title: "Quiet hours",
    help: "Notices wait until this time is over. Then one notice says how many there were. When somebody stops every agent, AMC still tells you.",
    careful: "A request that nobody answers in time ends without a yes.",
    find: "do not disturb night evening sleep pause mute notification", page: true, takesEffect: "now",
    control: { kind: "text", longest: 11, default: "",
      form: { pattern: "^(?:|(?!(.{5})-\\1$)(?:[01]\\d|2[0-3]):[0-5]\\d-(?:[01]\\d|2[0-3]):[0-5]\\d)$", words: "Write two different times, such as 22:00-07:00." } }
  },
  "start.tips": {
    group: "look", title: "Tips on Home",
    help: "One small tip a day at the end of Home, when nothing needs you.",
    find: "tip hint help learn beginner", page: true, takesEffect: "now", pro: true,
    control: { kind: "switch", default: true }
  },
  "start.page": {
    group: "computer", title: "The page AMC opens with",
    help: "When you start AMC or sign in. A page that needs an account opens Home until you have one. The link in the terminal opens Chat until you choose another page here.",
    find: "start home first page landing open launch begin", page: true, takesEffect: "now",
    control: { kind: "choice", values: { home: "Home", "last-chat": "The last chat", "new-chat": "A new chat", approvals: "Approvals", left: "The page I left" }, default: "home" }
  }
} as const satisfies Record<string, Setting>;
