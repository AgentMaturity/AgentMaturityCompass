---
"agent-maturity-compass": minor
---

Answer AMC's questions in Zed or JetBrains. `amc editor zed` asks at the terminal whether this editor may show AMC's questions and send your answer, and the usual answer is no. After a yes the AI can change files in this folder when you press "Yes, once" in the editor. AMC keeps the permission signed for this folder and this editor, and each answer names the editor. `amc editor` shows it, and `amc editor zed --take-back` ends it at once. Type `amc editor` again to get the new entry; an old one goes on without questions.
