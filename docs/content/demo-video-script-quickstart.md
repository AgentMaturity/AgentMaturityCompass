# Demo Video Script — 2 Minute AMC Quickstart

> **Duration:** 2:00  
> **Format:** Screen recording with professional narration voiceover  
> **Resolution:** 1920×1080 (16:9), 60fps  
> **Style:** Clean terminal (dark theme), calm/authoritative narrator  

---

## Scene 1 — Hook (0:00 – 0:10)

**Screen:** AMC logo / tagline slide — "Agent Maturity Compass — Trust, Measured."

**Narration:**
> "How do you assess your agent? Start with five questions, then check what AMC has recorded."

---

## Scene 2 — Install (0:10 – 0:25)

**Screen:** Clean terminal. Type:

```bash
curl -fsSL https://agentmaturity.co/install.sh | sh
```

**Expected output:**
```
added 1 package in 4s
```

Then:

```bash
amc --version
```

**Expected output:**
```
agent-maturity-compass v1.x.x
```

**Narration:**
> "One install. That's it. AMC is a single npm package — no Docker, no config files, no cloud account."

---

## Scene 3 — Init workspace (0:25 – 0:45)

**Screen:** Type:

```bash
mkdir my-agent && cd my-agent
amc init
```

**Screen** Show the workspace that AMC created. Keep keys and passwords off screen.

**Narration**
> "AMC keeps the workspace on this computer. The vault holds the signing keys."

---

## Scene 4 — Self-assessment (0:45 – 1:25)

Run this in a terminal.

```bash
amc quickscore --rapid
```

Show the first three prompts, answer all five, then pause on the preliminary result and its evidence label.

**Narration**
> "These answers come from you. AMC labels them as self-reported and limits the result to L1. Higher levels need evidence of what the agent did."

---

## Scene 5 — Dashboard (1:25 – 1:50)

**Screen:** Type:

```bash
amc dashboard serve --port 4173
```

Open the local address that AMC prints. Show which results have supporting records and which still need evidence.

**Narration**
> "Open a result to check what AMC recorded. A signature lets you check who signed the record and whether it changed."

---

## Scene 6 — Badge and close (1:50 – 2:00)

Use an agent with recorded evidence for the badge demonstration. Show the actual output.

```bash
amc badge
```

**Narration**
> "The badge reflects the agent’s records. Keep the evidence label with the result when you share it."

---

## Production Notes

### Recording Setup
- **Terminal:** Use a clean terminal profile (e.g., iTerm2 with Solarized Dark or similar)
- **Font size:** 16pt minimum for readability at 1080p
- **Typing speed:** Natural pace, ~40 WPM. Use a typing tool if needed for consistency.
- **Browser:** Chrome/Firefox, clean profile, no extensions visible, zoom 110%

### Audio
- Professional voiceover (male or female, neutral accent)
- No background music during terminal sections (distraction)
- Subtle intro/outro music (5s each) OK
- Audio: 48kHz, 16-bit minimum

### Editing
- Cut pauses > 1s during install/output rendering
- Add subtle zoom on key output lines (maturity level, gaps)
- Cursor highlight or box around important terminal output
- Smooth transitions between terminal and browser scenes

### Distribution
- Export: MP4 (H.264), 1080p, 60fps
- Thumbnail: AMC radar chart + "2 Min Quickstart" text
- Platforms: YouTube, GitHub README embed, landing page hero
