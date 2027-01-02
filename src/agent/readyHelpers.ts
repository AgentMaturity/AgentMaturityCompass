/** Three kinds of helper that a person can add with one press (docs/HELPERS.md). They only read. Adding one saves a normal file that the person can change. */
export interface ReadyHelper { readonly name: string; readonly description: string; readonly body: string; readonly tools: readonly string[] }

/** The tools of a helper that only reads. */
export const READING_TOOLS = Object.freeze(["ls", "glob", "grep", "fs.read"]);

export const READY_HELPERS: readonly ReadyHelper[] = Object.freeze([
  { name: "look-around", tools: READING_TOOLS,
    description: "Finds where something is in the folder. Use it before work on a part that you do not know yet.",
    body: `Find what the task asks for in this folder.

1. List the folders first. Then search for the words of the task and for words that mean the same.
2. Open only the files that fit. Read the part that matters.
3. Answer with a short list: the file, the line, and one sentence that says what stands there.

Say what you looked for and did not find. Do not guess.` },
  { name: "check-my-work", tools: READING_TOOLS,
    description: "Checks finished work for mistakes. Use it when something was written or changed and nobody has looked at it yet.",
    body: `Check the work that the task names. Somebody else did it, and you see it for the first time.

1. Read what was asked for. Then read the whole result.
2. Look for mistakes, missing parts, and places that do not agree with each other or with the other files.
3. For each one, name the file and the line, say what is wrong, and say what would be right.

Put what matters most first. Leave out matters of taste. If you find nothing, say so and name what you checked.` },
  { name: "read-long-texts", tools: READING_TOOLS,
    description: "Reads long texts to the end and brings back the short version. Use it for reports, logs, contracts and notes.",
    body: `Read each text of the task from the first line to the last. If a text comes in parts, read every part.

1. Write down what the text says about the question of the task, with the place where it stands.
2. Keep numbers, dates and names exactly as they are.
3. Answer in at most ten sentences or lines.

Say it when a text does not answer the question, and when you could not read all of it.` }
].map(one => Object.freeze(one)));
