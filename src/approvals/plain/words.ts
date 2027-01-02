/**
 * What common programs do, in one sentence each. The sentences are AMC's own: no word of a command stands in them.
 * A program with several uses has one sentence for each first word after its name, and "" for all others.
 */
type Uses = string | Readonly<Record<string, string>>;

const FILE_OF = (language: string): string => `Runs a program written in ${language}. What it does stands in the file that the command names.`;
const DELETES = "Deletes files or folders. They do not go to the bin.";
const CHANGES_RIGHTS = "Changes who may read or change files.";
const PRINTS = "Shows text from files.";
const DOWNLOADS = "Asks an address on the internet, and can also send something there.";
const COPIES_AWAY = "Copies files to another computer or from it.";
const CLOUD = "Works on something that runs outside this computer.";
const INSTALLS = "Installs packages. A package can run a program of its own while it is installed.";
const SHELL = "Starts another command line, which runs the command inside the quotes.";
const CHECKS_CODE = "Looks through the code for mistakes. With some options it also changes files.";
const TESTS = "Runs tests. Tests are programs of this project.";
const BUILDS = "Builds this project. The steps stand in its own files.";

const GIT: Uses = {
  "": "Works with Git, which keeps the history of this project.",
  status: "Shows which files changed.", diff: "Shows what changed in the files.", log: "Shows the history of the project.", show: "Shows one step of the history.",
  add: "Marks changes for the next commit.", commit: "Saves the marked changes in the history on this computer. Nothing is sent.",
  push: "Sends the history to a server, where others can see it.", pull: "Fetches the history from a server and changes the files here to match.",
  fetch: "Fetches the history from a server. The files here stay as they are.", clone: "Downloads a project from a server.",
  branch: "Lists, makes or deletes branches.", switch: "Changes the files to those of another branch.",
  checkout: "Changes files to another version. Changes that nobody saved can get lost.", restore: "Puts files back to an earlier version. Changes that nobody saved are lost.",
  reset: "Goes back to an earlier point of the history.", clean: "Deletes files that Git does not know.", stash: "Puts changes that nobody saved aside, or brings them back.",
  merge: "Joins another branch into this one.", rebase: "Writes the history of this branch anew.", rm: "Deletes files and marks that for the next commit.",
  mv: "Moves or renames files.", tag: "Lists, makes or deletes names for points of the history.", remote: "Shows or changes the servers of this project.", init: "Starts a history for this folder.", blame: "Shows who wrote each line."
};
const PACKAGES: Uses = {
  "": "Works with the packages of a JavaScript project.", install: INSTALLS, i: INSTALLS, ci: INSTALLS, add: INSTALLS, update: INSTALLS, upgrade: INSTALLS,
  uninstall: "Removes packages from this project.", remove: "Removes packages from this project.",
  publish: "Puts this project on the internet as a package that everybody can load.",
  ls: "Lists the packages of this project.", list: "Lists the packages of this project.", outdated: "Asks which packages have newer versions.", audit: "Asks which packages have known weak spots.",
  view: "Reads about a package.", pack: "Makes one file out of this project, ready to publish.", exec: "Starts a program from a package. It is downloaded first when it is not here."
};
const PIP: Uses = { "": "Works with Python packages.", install: INSTALLS, uninstall: "Removes Python packages.", list: "Lists the Python packages.", freeze: "Lists the Python packages with their versions.", show: "Shows facts about a Python package." };
const DOCKER: Uses = {
  "": "Works with containers, which are small computers inside this one.", ps: "Lists the containers that run.", images: "Lists the images on this computer.", logs: "Shows what a container wrote.",
  build: "Builds an image for containers. The steps stand in a file of the project.", run: "Starts a container. It can load a program from the internet and see folders that the command names.",
  exec: "Runs a command inside a container.", compose: "Starts, stops or shows the containers of this project.", stop: "Stops a container.", rm: "Deletes containers.", rmi: "Deletes images.",
  push: "Sends an image to a server, where others can load it.", pull: "Loads an image from the internet.", system: "Shows or deletes what Docker keeps on this computer."
};
const CARGO: Uses = { "": "Works with a Rust project.", build: BUILDS, check: CHECKS_CODE, clippy: CHECKS_CODE, test: TESTS, run: "Builds and starts the program of this project.", fmt: "Rewrites the layout of the code.", install: INSTALLS, add: INSTALLS, publish: "Puts this project on the internet as a package that everybody can load.", clean: "Deletes what earlier builds made." };
const GO: Uses = { "": "Works with a Go project.", build: BUILDS, test: TESTS, vet: CHECKS_CODE, run: "Builds and starts a program of this project.", fmt: "Rewrites the layout of the code.", get: INSTALLS, install: INSTALLS, mod: "Shows or changes the list of packages of this project." };

const USES: Readonly<Record<string, Uses>> = {
  git: GIT, npm: PACKAGES, pnpm: PACKAGES, yarn: PACKAGES, bun: PACKAGES, pip: PIP, docker: DOCKER, podman: DOCKER, cargo: CARGO, go: GO,
  uv: { "": "Works with a Python project and its packages.", add: INSTALLS, sync: INSTALLS, pip: INSTALLS, run: "Runs a program inside the Python project." },
  npx: "Starts a program from a package. It is downloaded first when it is not here.", bunx: "Starts a program from a package. It is downloaded first when it is not here.", uvx: "Starts a program from a package. It is downloaded first when it is not here.",
  node: FILE_OF("JavaScript"), deno: FILE_OF("JavaScript"), tsx: FILE_OF("TypeScript"), "ts-node": FILE_OF("TypeScript"), python: FILE_OF("Python"), ruby: FILE_OF("Ruby"), perl: FILE_OF("Perl"), php: FILE_OF("PHP"),
  vitest: TESTS, jest: TESTS, pytest: TESTS, mocha: TESTS, playwright: "Runs tests in a browser.", tox: TESTS,
  tsc: "Checks the types of TypeScript code. It can also write JavaScript files.", eslint: CHECKS_CODE, oxlint: CHECKS_CODE, ruff: CHECKS_CODE, mypy: CHECKS_CODE,
  prettier: "Checks the layout of the code, or rewrites it.", black: "Rewrites the layout of Python code.",
  make: BUILDS, gmake: BUILDS, cmake: BUILDS, ninja: BUILDS, mvn: BUILDS, gradle: BUILDS, gradlew: BUILDS, xcodebuild: BUILDS, vite: "Builds this project, or shows it at an address on this computer.",
  brew: "Installs, updates or lists programs of this computer.", apt: "Installs, updates or removes programs of this computer.", "apt-get": "Installs, updates or removes programs of this computer.",
  ls: "Lists files.", cat: PRINTS, head: PRINTS, tail: PRINTS, less: PRINTS, more: PRINTS, bat: PRINTS, jq: "Reads values out of data.", wc: "Counts lines and words.", sort: "Sorts lines.", uniq: "Leaves out repeated lines.", cut: "Shows a part of each line.", tr: "Replaces letters in text.",
  grep: "Searches text in files.", rg: "Searches text in files.", find: "Looks for files.", fd: "Looks for files.", tree: "Lists files and folders.", file: "Says what kind of file something is.", stat: "Shows size and dates of files.", du: "Shows how much room files take.", df: "Shows how much room is left on the disk.", diff: "Compares files.",
  sed: "Replaces text and shows the result.", awk: "Works through text line by line and shows the result.", echo: "Shows a text.", printf: "Shows a text.", pwd: "Shows which folder this is.", cd: "Goes into another folder for the commands after it.", test: "Checks something and says yes or no.",
  true: "Does nothing.", false: "Does nothing and says that it failed.", sleep: "Waits.", date: "Shows date and time.", whoami: "Shows which account of the computer runs this.", uname: "Shows which system this is.", which: "Shows where a program is.", ps: "Lists the programs that run.",
  env: "Shows settings of the command line, or starts a program with other settings.", export: "Sets a value for the commands after it.",
  mkdir: "Makes a folder.", touch: "Makes an empty file, or gives a file a new date.", cp: "Copies files. A file with the same name is replaced.", mv: "Moves or renames files. A file with the same name is replaced.", ln: "Makes a link to a file.", tee: "Writes text into a file.",
  rm: DELETES, rmdir: "Deletes empty folders.", unlink: DELETES, shred: "Overwrites files so that nobody can bring them back.", truncate: "Cuts files short.", dd: "Writes data straight to a file or a disk.", trash: "Puts files into the bin.",
  chmod: CHANGES_RIGHTS, chown: CHANGES_RIGHTS, tar: "Packs files into one, or unpacks them.", zip: "Packs files into one.", unzip: "Unpacks files.", gzip: "Makes files smaller.",
  kill: "Stops a program that runs.", pkill: "Stops programs by their name.", killall: "Stops programs by their name.", open: "Opens a file or an address with a program of this computer.",
  curl: DOWNLOADS, wget: "Downloads from the internet.", ssh: "Runs something on another computer.", scp: COPIES_AWAY, sftp: COPIES_AWAY, rsync: "Copies folders, also to another computer.", nc: "Opens a connection to another computer.", ping: "Asks whether another computer answers.",
  gh: "Works with GitHub in your name.", glab: "Works with GitLab in your name.", aws: CLOUD, gcloud: CLOUD, az: CLOUD, kubectl: CLOUD, helm: CLOUD, terraform: CLOUD, vercel: CLOUD, netlify: CLOUD, fly: CLOUD, heroku: CLOUD,
  psql: "Asks or changes a database.", mysql: "Asks or changes a database.", sqlite3: "Asks or changes a database.", "redis-cli": "Asks or changes a database.",
  sudo: "Runs the next command as the administrator of this computer.", doas: "Runs the next command as the administrator of this computer.",
  sh: SHELL, bash: SHELL, zsh: SHELL, dash: SHELL, fish: SHELL,
  xargs: "Runs a command for each line that it gets.", time: "Measures how long the next command takes.", timeout: "Stops the next command after a time.", nohup: "Lets the next command go on after the window is closed.", nice: "Runs the next command with less hurry.", exec: "Starts the next command.", command: "Starts the next command."
};

/** The sentence for a program and its first word, or null when AMC has none. */
export function programWords(program: string, use: string): string | null {
  const uses = Object.hasOwn(USES, program) ? USES[program]! : null;
  return uses === null || typeof uses === "string" ? uses : Object.hasOwn(uses, use) && use !== "" ? uses[use]! : uses[""]!;
}

interface Warning {
  /** The programs it belongs to; all when it is left out. */
  readonly of?: readonly string[];
  readonly use?: string;
  /** Looked for in every word after the name of the program. */
  readonly word: RegExp;
  readonly says: string;
}
const JS_PACKAGES = ["npm", "pnpm", "yarn", "bun"];
const WARNINGS: readonly Warning[] = [
  { of: ["rm"], word: /^(?:-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)$/, says: "It deletes whole folders with everything in them." },
  { of: ["git"], use: "push", word: /^(?:-f|--force(?:-with-lease.*)?|\+.+)$/, says: "It replaces the history on the server. The work of others can get lost." },
  { of: ["git"], use: "push", word: /^(?:-d|--delete|--mirror|:.+)$/, says: "It deletes something on the server." },
  { of: ["git"], use: "reset", word: /^--hard$/, says: "Changes that nobody saved are lost." },
  { of: ["git"], use: "clean", word: /^-[a-zA-Z]*f/, says: "The files it deletes do not come back." },
  { of: ["git"], use: "stash", word: /^(?:drop|clear)$/, says: "Changes that were put aside are lost." },
  { of: ["git"], use: "branch", word: /^(?:-D|-d|--delete)$/, says: "It deletes a branch." },
  { of: ["git"], word: /^--no-verify$/, says: "It skips the checks that this project runs at this point." },
  { of: ["find"], word: /^-delete$/, says: "It deletes every file that it finds." },
  { of: ["find", "fd"], word: /^(?:-exec(?:dir)?|-ok(?:dir)?|-x|--exec)$/, says: "It runs a command for the files that it finds." },
  { of: ["sed", "perl", "ruby"], word: /^(?:-[a-zA-Z]*i.*|--in-place.*)$/, says: "It changes the files themselves." },
  { of: ["chmod", "chown"], word: /^(?:-[a-zA-Z]*R[a-zA-Z]*|--recursive)$/, says: "It covers everything inside the folders." },
  { of: ["chmod"], word: /^(?:0?777|a\+.*w.*|o\+.*w.*)$/, says: "Everybody on this computer may then change these files." },
  { of: ["curl", "wget"], word: /^(?:-d.*|--data.*|-F.*|--form.*|-T.*|--upload-file.*|--json.*|--post-.*|-XPOST|-XPUT|-XDELETE|POST|PUT|PATCH|DELETE)$/, says: "It sends something to the address." },
  { of: JS_PACKAGES, word: /^(?:-g|--global)$/, says: "It changes programs of this computer, not only this project." },
  { of: ["docker", "podman"], word: /^(?:prune|--volumes)$/, says: "It deletes what containers have kept." },
  { of: ["rsync"], word: /^--delete.*$/, says: "It deletes files at the other end that are not here." }
];
const FORCE = "It is told to go on where the program would stop and ask.";

/** What to be careful about in one command. `sends`: a word in it names publishing, deleting or sending. */
export function warningsFor(program: string, words: readonly string[], sends: boolean): string[] {
  const said = WARNINGS.filter((row) => (row.of?.includes(program) ?? true) && (row.use === undefined || words.includes(row.use)) && words.some((word) => row.word.test(word))).map((row) => row.says);
  if (["sudo", "doas"].includes(program)) said.push("As the administrator a command can change everything on this computer.");
  if (program === "rm" ? words.some((word) => /^-[a-zA-Z]*f/.test(word)) && said.length === 0 : said.length === 0 && words.includes("--force")) said.push(FORCE);
  if (said.length === 0 && sends && programWords(program, "") === null) said.push("A word in it says that it publishes, deletes or sends.");
  return said;
}
