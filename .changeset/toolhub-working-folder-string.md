---
"agent-maturity-compass": major
---

ToolHub checks the working folder and the input a tool uses before it runs. Omit `cwd` to use the workspace. ToolHub also treats a null or empty working folder as the workspace. A supplied folder must otherwise be a string. Native Git and process tools resolve a relative folder under the workspace.

For Git commit and push, send `args` as an array of strings. For a process, send one binary name, an array of strings in `argv` and text values in `env`. AMC checks built-in Git and process commands against signed tool rules before asking for approval and again before running them. Request a new action if the signed settings check failed, the action policy changed or the tool moved to a different action class. Restoring an earlier setting cannot revive the request. It preserves empty and repeated arguments.

For a Git commit, use a text `message` or an `args` list. Omit an unused message. Remove null or numeric messages and extra fields from built-in commands. Omit `args` for the fixed ToolHub Git status check. AMC also checks process rules in execution order, starting with the binary.

Check existing integrations before upgrading. Use a string or a list of strings for each argument a path, host, binary or command rule reads. The native shell needs a text command when command rules apply. Extra fields on other tools still follow their own schemas.

Open a pending command in Studio to review its program, folder and ordered arguments. For Studio approval, attach a valid signed work order with a reason and use a signed-in local reviewer account. Open the request again after an update. A command whose dispatch has begun cannot receive a new Studio vote. If AMC cannot show the whole command, refuse it and ask for a fresh request. Receipt text preserves repeated and empty arguments and quotes words with spaces or separators. Treat the text as a display and use the signed record for verification.
