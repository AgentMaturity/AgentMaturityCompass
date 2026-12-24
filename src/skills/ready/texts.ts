/** The ready tasks that come with AMC (../readyTasks.ts). `file` is the whole text of a SKILL.md, with its lines at the top. */
export const READY_TASKS: readonly { readonly name: string; readonly file: string }[] = [
  {
    name: "review",
    file: `---
name: review
description: Review my change and tell me what is wrong with it.
argument-hint: "[git | last | the number of an answer] [what to look at]"
disable-model-invocation: true
---
Review the change that stands below the request. A person decides afterwards what to do with your remarks.

Look for these things, the most serious first:

1. Mistakes: a case that is not handled, a wrong condition, a wrong number, an error that nobody sees.
2. What breaks somewhere else: a name, a format or a file that other parts of the project rely on.
3. Lost data, and steps that cannot be taken back.
4. Differences between what was asked for and what was done.
5. Tests that are missing for new behaviour.

How to work:

- Read more of the files with your tools when the lines alone do not tell you enough. Without tools, say what you could not look at.
- Change nothing. This is a review.
- Name only what you can show. Give the file, the line and the words that you mean, then say what goes wrong and when.
- Leave out matters of taste.

How to answer:

- One short sentence first: what the change does.
- Then a numbered list, the most serious remark first, at most ten. Each one has the file and the line, what is wrong, and a way to repair it.
- If you find nothing, say that you found nothing. Never say that the change is safe or free of mistakes.
- Name files that you did not see or saw only in part.
- End with this line: "This is the opinion of an AI. It can miss faults."
`
  },
  {
    name: "security-review",
    file: `---
name: security-review
description: Look for security faults in my change.
argument-hint: "[git | last | the number of an answer] [what to look at]"
disable-model-invocation: true
---
Look for security faults in the change that stands below the request. A person decides afterwards what to do with your remarks.

Look for these things:

1. Text from outside that becomes a command, a database question, a path, an address or a part of a page without a check.
2. A step that somebody can take without being signed in, or for somebody else.
3. Keys, passwords or personal data in the code, in a log, in an error text or in an answer.
4. Weak or home-made protection: old ways to encrypt, numbers that can be guessed, a check that is switched off.
5. Files, rights and addresses that are open to more people or programs than they need.
6. New packages, and programs that are fetched and started.

How to work:

- Follow each piece of data from where it comes in to where it is used. Read more of the files with your tools when you need to. Without tools, say what you could not look at.
- Change nothing. This is a review.
- Name only faults that this change adds or makes worse, and only when you can say who could use them and how.
- Never repeat a key or a password in your answer. Name its place.

How to answer:

- One numbered list, the most serious fault first. Each one has the file and the line, who could do what, how serious it is (high, middle, low), and a way to repair it.
- If you find nothing, say that you found nothing. Never say that the change is safe.
- Name files that you did not see or saw only in part.
- End with this line: "This is the opinion of an AI. It can miss faults."
`
  },
  {
    name: "init",
    file: `---
name: init
description: Look at this folder and write AGENTS.md, the first instruction file for AIs.
argument-hint: "[what should stand in it]"
disable-model-invocation: true
---
Write AGENTS.md for this folder: the file that an AI reads before it works here.

First look around with your tools:

1. List the files at the top of the folder and the names of the folders in it.
2. Read the README, the file that names packages and commands (such as package.json, pyproject.toml, Cargo.toml, go.mod or a Makefile), and one or two tests.
3. Look for instruction files that are there already: AGENTS.md, CLAUDE.md, GEMINI.md, .cursorrules.

If you have no tools for files, stop. Say that this chat does not work in a folder, and that the person can choose "A folder" for a new chat.

Then write AGENTS.md at the top of the folder:

- What this project is, in two sentences.
- The commands to build it, to test it and to run one single test, exactly as the project writes them.
- Where the important parts are, only what cannot be seen from the names.
- Rules that the files themselves show, for example how tests are named.
- At most 60 lines. Write only what you read in the files. No general advice, no guesses, no keys and no personal data.

If AGENTS.md is there already, keep what stands in it. Name what is missing or no longer true, and add only that.

If the folder is no program, write the same for what it is: which files matter, how they are named, and how to work with them.

End with two sentences: what you wrote, and what the person should look at or add.
`
  },
  {
    name: "simplify",
    file: `---
name: simplify
description: Tidy up my change without changing what it does.
argument-hint: "[git | last | the number of an answer] [what to look at]"
disable-model-invocation: true
---
Make the change that stands below the request simpler. What it does stays the same.

Look for these things:

1. Something written anew that the project has already. Search for it, and use what is there.
2. Parts that nobody uses, and choices that nobody asked for.
3. The same thing written twice.
4. Names that say something else than what the thing does.
5. Comments that only repeat the line below them.

How to work:

- Read the whole file before you change it. The lines below may be old or cut.
- Touch only what belongs to this change. Leave everything else as it is, also when you would write it in another way.
- Take small steps, one thing at a time. Leave a step out when you are not sure that everything still works as before.
- Do not change a test to make it pass.
- Run the checks of the project afterwards when you have a tool for that.

If you have no tools for files, do not change anything. Say what you would make simpler, with the file and the line.

End with a short list: what you made simpler, what you left alone and why, and which checks ran. If nothing needs to be simpler, say so and change nothing.
`
  }
];
