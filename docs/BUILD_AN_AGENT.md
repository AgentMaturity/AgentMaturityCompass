# Build an agent

An agent is an AI with one job, its own rules and its own record. You describe the job. AMC writes a plan. Nothing starts until people have agreed.

## Look at one first

On **Home**, choose **See an agent at work**. The facts are made up. An agent wants to do something, and AMC stops it until somebody says yes.

To try one job with made-up facts, open **More** on Home and choose **Try a guided example**. You need to be the local owner.

## Give an agent a job

1. On **Home**, choose **Give an agent a job**.
2. Answer five questions: what it does, what it may read, who reads its answers, what it must never do, and what a good answer is. **All 41 ideas** gives you examples by field.
3. Press **Write the plan** and read it.
4. Fill in **Setup**, **Rules** and **Go live** with **Answer them**, one question at a time.
5. Press **Ask for approval**. The people you invited read the same plan under **Approvals**.

Did a chat already do what you need? Open **More** under the answer and choose **Let an agent do this**. AMC takes what you wrote over into the job, and the plan opens beside the chat.

## Choose its AI

**Setup** asks **Which AI does the work?** The AI that you use in **Chat** stands first. Choose a company to see its models.

Once **Setup** is carried out, a new chat with the agent on the page **Chat** begins with that AI. When AMC cannot use it now, for example because its key is missing, your usual AI answers and the chat says why. When a newer **Setup** is refused, the AI of the one before stays. In a terminal, `amc chat --agent <id>` begins with your usual AI. To take another one there, add `--ai <company/model>`.

An agent whose programs ask through the AMC gateway gets another AI in a terminal: `amc provider add --agent <id>`. [Provider setup](PROVIDERS.md) shows what AMC asks and what it signs.

## Use it on your own

With a low or medium risk you need nobody else to set up an agent and use it on this computer. At the end of **Setup** the page says **Your agent is set up**. Press **Talk to it** to give it something to do in a chat. AMC records what it answers and does.

From its first chat on the AI is told its job, what it may read, what it must never do and when an answer is good. Ask it "What must you never do?" to hear it. An open chat on the page keeps the lines that it began with. In the terminal, `amc chat --agent <id>` gives the AI the newest lines with each message.

When AMC cannot read these lines, the chat says that it works without them. Carry out the part **Job** once more, and AMC writes them anew. When the part **Rules** was carried out before, that part writes them. Every part of the plan says so too.

To change its job or what it must never do, open **Job** in its plan and press **Change my answers**. Once the job is signed off, the parts after it are done again.

When a rule of the workspace or a file of the agent has changed, its next step is **Make a new version**. Open the plan, press **Change my answers** and save one answer. In **Setup**, **Rules** and **Go live** it can stay as it is. AMC then makes the plan with the rules of today, and you go through its steps once more.

## Who has to agree

You can write a plan alone. While nobody else can sign in and the risk is low or medium, you also say yes yourself to **Job** and to the beginning of **Setup**, and the record shows it. Then the agent works for you in **Chat**. With a high risk you need other people from the start. The sign-off of **Setup**, the **Rules** and **Go live** need them too: nobody approves their own plan there. Under the usual rules two other people say yes. When the signed rules of your workspace ask for more, the first page of a new agent and the end of **Setup** say how many. Press **Invite someone** at the end of **Setup**, or open **People and roles**.

The plan is written in AMC. The place where the agent works for real is a server of yours. [What a real start needs](A4_FORGE.md#deployment-boundary) says which parts AMC does and which parts you do.

## Test it before you trust it

Open **Agents** and choose the agent.

- **Tests**: choose **Write the first test**. Give the agent a made-up case and write the answer that you expect. A test compares words. Read the answer yourself too.
- **Score**: choose **Run the full score**. It says how much evidence AMC has for each question, from level 0 to 5. A question that you only answer yourself reaches at most level 1.

In a terminal, `amc run` scores the folder from its records.

## Watch it and stop it

**Agents** shows what each agent did last. Open one to see its steps, or press **Stop it**. AMC can warn you when a new score is worse than the last ones.

## Not a whole agent?

- A question every morning: [ask an AI at set times](HELPERS.md#ask-an-ai-at-set-times)
- The same instructions again and again: [write a skill](NATIVE_SKILLS.md)
- An agent that you already have: [connect it](CONNECT.md)
- An agent in your own code: [the SDK](NATIVE_SDK.md)
- An agent for your list, without a plan: type `amc agent add` in a terminal. It asks what the agent does, its name and its AI. [Agents side by side](FLEET.md#setup) shows more.

## Read on

- [A4 Forge](A4_FORGE.md), the builder in every detail
- [Industry Packs](DOMAIN_PACKS.md): questions by field, drafted by AI and checked by no expert
- [After the first score](AFTER_FIRST_SCORE.md)
- [Agents side by side](FLEET.md)
