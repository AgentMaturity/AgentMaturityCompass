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

## Who has to agree

You can write a plan alone. While nobody else can sign in and the risk is low or medium, you also say yes yourself to **Job** and to the beginning of **Setup**, and the record shows it. With a high risk, and from the end of **Setup** on, you need other people: nobody approves their own plan there. Under the usual rules for regulated work, two other people finish **Setup**. Invite them under **People and roles**.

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

## Read on

- [A4 Forge](A4_FORGE.md), the builder in every detail
- [Industry Packs](DOMAIN_PACKS.md): questions by field, drafted by AI and checked by no expert
- [After the first score](AFTER_FIRST_SCORE.md)
- [Agents side by side](FLEET.md)
