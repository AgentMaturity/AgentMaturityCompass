---
"agent-maturity-compass": minor
---

Add a disabled-by-default local Studio preview for background text tasks with approval waits, a signed queue, crash recovery without tool replay and explicit cleanup status. SQLite schema 18 adds the queue index. Older tools can refuse the upgraded workspace. Use a separate workspace for testing.

Verify encrypted action receipts and migrated budget evidence before reporting task status or allowing another request.

Add bounded signed text workflows to the same Studio preview. Each event permission can start only its approved workflow. Existing schedules stay on the foreground runner.

If you close Studio before it sends an opt-in background text task, Studio can now send it once after restart. You can cancel while it is paused. Recovery requires a signed handoff from the previous writer, a fresh permission check and a record showing no earlier turn or request. Tasks with tools, checks, schedules, drafts or workflows are excluded.
