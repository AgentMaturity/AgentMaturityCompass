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
  "code.editor": {
    group: "computer", title: "Files open in",
    help: "The page with the changes of a chat has a button for each file. Choose what it does. With more than one JetBrains program, AMC opens the first one that it finds.",
    find: "editor ide vscode visual studio code cursor zed sublime xcode jetbrains intellij finder explorer open", pro: true, page: true, takesEffect: "now",
    control: { kind: "choice", values: { folder: "Show in folder", code: "VS Code", cursor: "Cursor", zed: "Zed", sublime: "Sublime Text", xcode: "Xcode", jetbrains: "JetBrains" }, default: "folder" }
  }
} as const satisfies Record<string, Setting>;
