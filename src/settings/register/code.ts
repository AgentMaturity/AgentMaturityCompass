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
    help: "Enter a name and address like Sam Fox <sam@example.org> for Git commits made by your chat. Leave it empty to give the chat no name. A folder with its own name keeps it.",
    careful: "The commands of your chats can read this name and this address.",
    find: "commits in my chats carry my name git commit author email user.name user.email identity unknown tell me who you are", pro: true, takesEffect: "now",
    control: { kind: "text", longest: 300, like: "^(?:[^<>]+<[^<>\\s]+@[^<>\\s]+>)?$", example: "Sam Fox <sam@example.org>", default: "" }
  },
  "code.hidden-words": {
    group: "privacy", title: "Words that an AI does not see",
    help: "Write names, places or numbers, one on each line. When a file, a web page or a command in your chats holds one, the AI sees a placeholder there.",
    careful: "Your messages, attachments and the folder name reach the AI unchanged. This applies to AMC chats only. The AI cannot rewrite a line containing a placeholder.",
    find: "redact mask hide secret private name customer personal data pii", pro: true, takesEffect: "now",
    control: { kind: "list", most: 50, longest: 100, shortest: 3, default: [] }
  },
  "code.editor": {
    group: "computer", title: "Files open in",
    help: "The page with the changes of a chat has a button for each file. Choose what it does. With more than one JetBrains program, AMC opens the first one that it finds.",
    find: "editor ide vscode visual studio code cursor zed sublime xcode jetbrains intellij finder explorer open", pro: true, page: true, takesEffect: "now",
    control: { kind: "choice", values: { folder: "Show in folder", code: "VS Code", cursor: "Cursor", zed: "Zed", sublime: "Sublime Text", xcode: "Xcode", jetbrains: "JetBrains" }, default: "folder" }
  }
} as const satisfies Record<string, Setting>;
