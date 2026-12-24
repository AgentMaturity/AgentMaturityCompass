---
"agent-maturity-compass": minor
---

A question takes a pipe along now. `cat error.log | amc agent-loop run "Why did this fail?"` sends the question first and the text from the pipe after it. Before, AMC left the text out. A program that starts AMC with an open input that never says anything waits three seconds, and AMC then asks only the question.
