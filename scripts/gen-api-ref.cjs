#!/usr/bin/env node
// Auto-generate API_REFERENCE.md from source
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');

/** A bar inside a table cell starts a new cell unless a backslash stands before it. */
const cell = (text) => text.replaceAll('|', '\\|');

// 1. Extract CLI commands from cli.ts
function extractCliCommandsFromInventory() {
  const inventoryPath = path.join(ROOT, 'docs', 'CLI_COMMAND_INVENTORY.md');
  if (!fs.existsSync(inventoryPath)) {
    return null;
  }

  const body = fs.readFileSync(inventoryPath, 'utf8');
  const commands = [];
  for (const line of body.split('\n')) {
    if (!line.startsWith('| `amc ')) {
      continue;
    }

    const cells = line.slice(2, -2).split(' | ').map((text) => text.replaceAll('\\|', '|'));
    const command = cells[0]?.match(/^`amc ([^`]+)`$/)?.[1];
    if (!command) {
      continue;
    }

    const description = cells[1] || '';
    const optionCell = cells[2] || '-';
    const options = optionCell === '-'
      ? []
      : optionCell.split('<br>').map((flag) => ({
        flag: flag.replaceAll('`', ''),
        desc: ''
      }));
    const aliasCell = cells[3] || '-';
    const aliases = aliasCell === '-'
      ? []
      : aliasCell.split(', ').map((alias) => alias.replaceAll('`', ''))
        // A one-word alias renames the last segment (`domain pack access` → `domain pack subscribe`);
        // a multi-word alias is already a full path under an aliased parent.
        .map((alias) => (alias.includes(' ') ? alias : [...command.split(' ').slice(0, -1), alias].join(' ')));
    commands.push({ name: command, description, options, aliases, line: commands.length + 1 });
  }

  return commands.length > 0 ? commands : null;
}

function extractCliCommands() {
  const inventoryCommands = extractCliCommandsFromInventory();
  if (inventoryCommands) {
    return inventoryCommands;
  }

  const cli = fs.readFileSync(path.join(SRC, 'cli.ts'), 'utf8');
  const lines = cli.split('\n');
  const commands = [];
  let currentCmd = null;
  
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    
    // Match .command("name") patterns
    const cmdMatch = line.match(/\.command\(["']([^"']+)["']\)/);
    if (cmdMatch) {
      if (currentCmd) commands.push(currentCmd);
      currentCmd = { name: cmdMatch[1], description: '', options: [], line: i + 1 };
      
      // Check for .description() on same line or next few lines
      const descMatch = line.match(/\.description\(["']([^"']+)["']\)/);
      if (descMatch) currentCmd.description = descMatch[1];
    }
    
    if (currentCmd && !currentCmd.description) {
      const descMatch = line.match(/\.description\(["']([^"']+)["']\)/);
      if (descMatch) currentCmd.description = descMatch[1];
    }
    
    // Match .option() patterns
    if (currentCmd) {
      const optMatch = line.match(/\.option\(["']([^"']+)["']\s*,\s*["']([^"']+)["']/);
      if (optMatch) {
        currentCmd.options.push({ flag: optMatch[1], desc: optMatch[2] });
      }
    }
  }
  if (currentCmd) commands.push(currentCmd);
  return commands;
}

// 2. Extract config types
function extractConfigTypes() {
  const configFile = fs.readFileSync(path.join(SRC, 'config', 'configTypes.ts'), 'utf8');
  return configFile;
}

// 3. Extract assurance packs
function extractAssurancePacks() {
  const packsDir = path.join(SRC, 'assurance', 'packs');
  const files = fs.readdirSync(packsDir).filter(f => f.endsWith('.ts') && f !== 'index.ts' && f !== 'industryPackManifest.ts');
  const packs = [];
  
  for (const file of files) {
    try {
      const content = fs.readFileSync(path.join(packsDir, file), 'utf8');
      // Extract pack id/name
      const idMatch = content.match(/id:\s*["']([^"']+)["']/);
      const nameMatch = content.match(/name:\s*["']([^"']+)["']/);
      // A description may be split into "a" + "b" literals; join the pieces.
      const descMatch = content.match(/description:\s*(["'][^"']+["'](?:\s*\+\s*["'][^"']*["'])*)/);
      const description = descMatch ? [...descMatch[1].matchAll(/["']([^"']*)["']/g)].map(m => m[1]).join('') : '';
      const categoryMatch = content.match(/category:\s*["']([^"']+)["']/);
      
      // Extract assertions/checks
      const assertions = [];
      const assertMatches = content.matchAll(/(?:id|assertionId|checkId):\s*["']([^"']+)["']/g);
      for (const m of assertMatches) {
        if (!assertions.includes(m[1])) assertions.push(m[1]);
      }
      
      packs.push({
        file,
        id: idMatch?.[1] || file.replace('.ts', ''),
        name: nameMatch?.[1] || file.replace('.ts', '').replace(/Pack$/, ''),
        description,
        category: categoryMatch?.[1] || '',
        assertions
      });
    } catch (e) {
      packs.push({ file, id: file.replace('.ts', ''), name: file, description: 'Parse error', assertions: [] });
    }
  }
  return packs;
}

// 4. Extract assurance schema
function extractAssuranceSchema() {
  try {
    const schema = fs.readFileSync(path.join(SRC, 'assurance', 'assuranceSchema.ts'), 'utf8');
    return schema;
  } catch { return ''; }
}

// Build the reference
const commands = extractCliCommands();
const configSource = extractConfigTypes();
const packs = extractAssurancePacks();
const schemaSource = extractAssuranceSchema();
const commandCount = commands.length.toLocaleString('en-US');

// Group commands by parent
const groups = {};
for (const cmd of commands) {
  // Determine group from context (line number proximity to parent command definitions)
  groups[cmd.name] = groups[cmd.name] || [];
}

let md = `# AMC API Reference

> Auto-generated from source on ${new Date().toISOString().split('T')[0]}

## Table of Contents

- [Studio requests, response fields and error codes](API_SURFACES.md#chat-rules-and-copies)
- [CLI Commands](#cli-commands)
- [Configuration Options](#configuration-options)
- [Assurance Packs](#assurance-packs)
- [Assertion Schema](#assertion-schema)

---

## CLI Commands

AMC provides ${commandCount} public CLI command paths in the live command inventory.

| # | Command | Description |
|---|---------|-------------|
${commands.map((c, i) => `| ${i+1} | \`amc ${c.name}\` | ${cell(c.description)} |`).join('\n')}

### Command Details

${commands.filter(c => c.options.length > 0 || c.aliases?.length > 0).map(c => `#### \`amc ${c.name}\`

${c.description}

${c.aliases?.length > 0 ? `Alias: ${c.aliases.map(alias => `\`amc ${alias}\``).join(', ')}
` : ''}
| Option | Description |
|--------|-------------|
${c.options.length > 0 ? c.options.map(o => `| \`${cell(o.flag)}\` | ${cell(o.desc || '-')} |`).join('\n') : '| - | - |'}
`).join('\n')}

---

## Configuration Options

\`\`\`typescript
${configSource}
\`\`\`

---

## Assurance Packs

This table lists <!-- amc:count:assurancePackFiles -->${packs.length}<!-- /amc:count --> assurance pack source files in \`src/assurance/packs/\`. Registered packs (returned by \`listAssurancePacks()\`) can differ in number; the README states the registered count.

| # | Pack ID | Name | Category | Assertions |
|---|---------|------|----------|------------|
${packs.map((p, i) => `| ${i+1} | \`${p.id}\` | ${p.name} | ${p.category} | ${p.assertions.length} |`).join('\n')}

### Pack Details

${packs.filter(p => p.description || p.assertions.length > 0).map(p => `#### ${p.name}

- **ID:** \`${p.id}\`
- **File:** \`${p.file}\`
- **Category:** ${p.category || 'N/A'}
- **Description:** ${p.description || 'N/A'}
${p.assertions.length > 0 ? `- **Assertions:** ${p.assertions.map(a => `\`${a}\``).join(', ')}` : ''}
`).join('\n')}

---

## Assertion Schema

\`\`\`typescript
${schemaSource}
\`\`\`

---

*Generated by \`scripts/gen-api-ref.cjs\`*
`;

md = md.replace(/[ \t]+$/gm, '');

const outPath = path.join(ROOT, 'docs', 'API_REFERENCE.md');

// The header carries a generation date, so byte comparison would flag any file
// not regenerated today. Drift means the *content* changed.
const withoutDate = (text) => text.replace(/^> Auto-generated from source on .*$/m, '');

if (process.argv.includes('--check')) {
  // This generator had no npm script and no workflow: docs/API_REFERENCE.md
  // announced "Auto-generated from source" while nothing regenerated it, and
  // had drifted from the source it claims to describe.
  if (!fs.existsSync(outPath)) {
    console.error('docs/API_REFERENCE.md is missing. Run: npm run gen:api-ref');
    process.exit(1);
  }
  const committed = fs.readFileSync(outPath, 'utf8');
  if (withoutDate(committed) !== withoutDate(md)) {
    console.error(
      'docs/API_REFERENCE.md no longer matches the source it is generated from.\n' +
        '  Run: npm run gen:api-ref'
    );
    process.exit(1);
  }
  console.log('docs/API_REFERENCE.md matches the source.');
  process.exit(0);
}

fs.writeFileSync(outPath, md);
console.log(`Written docs/API_REFERENCE.md`);
console.log(`  Commands: ${commands.length}`);
console.log(`  Packs: ${packs.length}`);
console.log(`  Config source: ${configSource.split('\n').length} lines`);
