# Inspect a browser and a demo database through AMC

Use a disposable, trusted AMC workspace on Node 22 with Chrome installed, a configured model and an unlocked vault. Keep customer files, real database credentials and browser profiles out of this workspace. Local MCP programs run with the operating system access of the launching user. Review both packages and their dependencies before starting them.

## Install the two servers

Run these commands in that workspace. Keep the generated lockfile and use `npm ci --ignore-scripts` to reproduce the resolved dependencies.

```sh
npm install --ignore-scripts --save-exact @playwright/mcp@0.0.87 @bytebase/dbhub@2.2.0
```

The [Playwright MCP server](https://github.com/microsoft/playwright-mcp) uses a temporary browser profile. [DBHub](https://github.com/bytebase/dbhub) uses sample data in memory. Keep the workspace free of other DBHub configuration. The only database operation granted here is [schema discovery](https://dbhub.ai/tools/search-objects).

## Review one tool per server

At an interactive terminal, check each catalog and the proposed grant before confirming. Stop if the requested name or behavior differs. A read grant describes the selected operation. It does not restrict the server process.

```sh
amc mcp add browser --scope project --tool browser_snapshot --action-class READ_ONLY -- node node_modules/@playwright/mcp/cli.js --isolated --headless
amc mcp add database --scope project --tool search_objects --action-class READ_ONLY -- node node_modules/@bytebase/dbhub/dist/index.js --transport stdio --demo
amc mcp list --json
```

Check that both project entries are reviewed, signed and mountable. AMC checks the launch and catalog pins again on mount. The entry file pin excludes imported dependencies. If a package or tool changes, review the diff and repeat the affected add command with `--force` before the separator.

## Make and inspect the calls

```sh
amc agent-loop chat --mcp project:browser --mcp project:database --tools workspace --approve-tools READ_ONLY
```

Ask the agent to take a snapshot of the initial blank tab with `browser_snapshot` and to list demo tables with `search_objects` using `{"object_type":"table"}`. The browser may have no content. Neither navigation nor arbitrary SQL is granted by this recipe. Workspace tools remain subject to the workspace policy.

Use `amc session show <id>` with the session ID from the run. Look for a tool decision for each generated tool name and check the result for that call. A model can skip a request. A successful mount alone says nothing about execution.

The repository check `pnpm exec vitest run tests/mcpBrowserDatabaseRecipe.test.ts` substitutes local stdio servers for the two packages, signs the grants, dispatches through AMC and checks both audit rows. It requires no model, browser login or database account. The check covers the integration path only. Run the interactive steps to qualify the installed packages on your machine.
