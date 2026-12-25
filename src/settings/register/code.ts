import type { Setting } from "../settingTypes.js";

export const CODE_SETTINGS = {
  "code.commit-line": {
    group: "tools", title: "Line in your commits",
    help: "AMC puts this line at the end of every commit that you make here. It may say that an AI helped. Empty means no line.",
    find: "git commit message co-authored attribution trailer signature", pro: true, takesEffect: "now",
    control: { kind: "text", longest: 200, default: "" }
  },
  "code.commit-record": {
    group: "tools", title: "Number of the chat in your commits",
    help: "On adds the number of the chat to every commit that you make here. With the number you find the signed record.",
    careful: "Everybody who can read the commit sees the number, but not the chat.",
    find: "git commit message session record trailer", pro: true, takesEffect: "now",
    control: { kind: "switch", default: false }
  },
  "code.chat-name": {
    group: "tools", title: "Your name in commits of an AI",
    help: "The commands of an AI in your chats do not know your name, so Git refuses their commits. Write Sam Fox <sam@example.org>, and they carry your name. Empty means no name. A folder that has a name of its own keeps that one.",
    careful: "The commands of your chats can read this name and this address.",
    find: "commits in my chats carry my name git commit author email user.name user.email identity unknown tell me who you are", takesEffect: "now",
    control: { kind: "text", longest: 300, form: { pattern: "^(?:[^<>]+<[^<>\\s]+@[^<>\\s]+>)?$", words: "Write it like this: Sam Fox <sam@example.org>" }, default: "" }
  },
  "code.hidden-words": {
    group: "privacy", title: "Words that an AI does not see",
    help: "Write names, places or numbers, one on each line. When a file, a web page or a command in your chats holds one, the AI sees a placeholder there.",
    careful: "What you write or attach yourself goes to the AI as it is, and so does the name of the folder. This counts for the chats of AMC, not for Claude Code or another program. An AI cannot rewrite a line in which it sees a placeholder.",
    find: "redact mask hide secret private name customer personal data pii", takesEffect: "now",
    control: { kind: "list", most: 50, longest: 100, shortest: 3, default: [] }
  },
  "code.editor": {
    group: "computer", title: "Files open in",
    help: "The page with the changes of a chat has a button for each file. Choose what it does. With more than one JetBrains program, AMC opens the first one that it finds.",
    find: "editor ide vscode visual studio code cursor zed sublime xcode jetbrains intellij finder explorer open", pro: true, page: true, takesEffect: "now",
    control: { kind: "choice", values: { folder: "Show in folder", code: "VS Code", cursor: "Cursor", zed: "Zed", sublime: "Sublime Text", xcode: "Xcode", jetbrains: "JetBrains" }, default: "folder" }
  }
} as const satisfies Record<string, Setting>;
