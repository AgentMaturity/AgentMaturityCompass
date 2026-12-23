# AMC Social Media Launch Plan

## Launch Timeline

### Pre-Launch (1 week before)
- [ ] Create X/Twitter account (@AMCscore or @AgentMaturity)
- [ ] Post 3 "teaser" threads about the problem (trust gap in AI agents)
- [ ] Engage with AI safety / agent builder communities

### Launch Day
- [ ] Show HN post (see show-hn-draft.md)
- [ ] r/LocalLLaMA post
- [ ] r/MachineLearning post  
- [ ] X/Twitter announcement thread
- [ ] LinkedIn post (Sid's profile)
- [ ] ProductHunt launch

### Post-Launch (week 1-2)
- [ ] Respond to all HN/Reddit comments within 2 hours
- [ ] Post daily X threads on specific features
- [ ] Write dev.to / hashnode tutorial posts
- [ ] Engage with anyone who mentions AMC

## Content Calendar (Launch Week)

### Day 1: Launch
- HN, Reddit, X announcement
- "Why we built AMC" thread

### Day 2: The Evidence Thesis  
- Thread: "Your agent says it's safe. Can it prove it?"
- Screenshot of `amc run --score-only` output

### Day 3: Compliance
- Thread: "EU AI Act enforcement starts Aug 2026. Here's how to be ready in 60 seconds."
- `amc comply report --framework EU_AI_ACT` demo

### Day 4: Red Teaming
- Thread: "We threw 147 attack scenarios at our own agent. Here's what happened."
- Share dogfood report findings

### Day 5: Framework Adapters
- Thread: "Zero code changes. One environment variable. Score any agent."
- Demo with LangChain, CrewAI, Claude Code

### Day 6: Industry Packs
- Thread: "41 Industry Packs, free in the current source build: sector questionnaires for healthcare (HIPAA), finance (MiFID II) and more. Self-reported and experimental, never a compliance verdict. The published 1.1.1 release still asks for a licence."
- Domain pack walkthrough

### Day 7: What's Next
- Thread: "Week 1 stats + roadmap + what we're building next"
- Community feedback synthesis

## X/Twitter Thread Templates

### Announcement Thread
```
🧭 Introducing Agent Maturity Compass (AMC)

The credit score for AI agents. Open source, free, 60 seconds.

One command. No account. No API key.

curl -fsSL https://agentmaturity.co/install.sh | sh && amc

Thread 🧵
```

### Problem Thread
```
Your AI agent has a trust problem.

Not because it's malicious. Because it can't prove it isn't.

Today: agents self-report safety. Docs say "safe." Creators say "compliant."

Zero evidence. Zero verification. Zero receipts.

Here's what we're doing about it 🧵
```

## Key Metrics to Track
- GitHub stars (target: 500 in first week)
- npm installs (target: 1000 in first week)
- HN points + comments
- Reddit upvotes + engagement
- X followers / impressions
- Community contributions (issues, PRs, discussions)
