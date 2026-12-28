/**
 * The addresses behind the pages where a person sets AMC up: skills, helpers, hooks, add-ons, folders, this computer, their own
 * settings, what leaves. A part of API_ROUTE_REGISTRY (index.ts), in a file of its own because that list is long.
 */
import { handleKeyProgramRoute } from './keyProgramRouter.js';
import type { ApiRouteDefinition } from './index.js';
import { handleHooksRoute } from '../extensions/hooksRouter.js';
import { handleAboutYouRoute } from './aboutYouRouter.js';
import { handleAccountRoute } from './accountRouter.js';
import { handleBringRoute } from './bringRouter.js';
import { handleChangesRoute } from './changesRouter.js';
import { handleCopiesRoute } from './copiesRouter.js';
import { handleComputerRoute } from './computerRouter.js';
import { handleEvidenceSummaryRoute } from './evidenceSummaryRouter.js';
import { handleFenceRoute } from './fenceRouter.js';
import { handleFoldersRoute } from './foldersRouter.js';
import { handleHelperKindsRoute } from './helperKindsRouter.js';
import { handleInstructionsRoute } from './instructionsRouter.js';
import { handleKeepingRoute } from './keepingRouter.js';
import { handleLeavesRoute } from './leavesRouter.js';
import { handleOtherProgramsRoute } from './otherProgramsRouter.js';
import { handleAddonsRoute } from './pluginAddons.js';
import { handleProgramPassRoute } from './programPassRouter.js';
import { handleSchedulesRoute } from './schedulesRouter.js';
import { handleSettingChangesRoute } from './settingChangesRouter.js';
import { handleSettingsRoute } from './settingsRouter.js';
import { handleSetupsRoute } from './setupsRouter.js';
import { handleSigningKeysRoute } from './signingKeysRouter.js';
import { handleSkillsRoute } from './skillsRouter.js';
import { handleSurfacesRoute } from './surfacesRouter.js';
import { handleToldRoute } from './toldRouter.js';

export const PERSON_ROUTES: readonly ApiRouteDefinition[] = [
  {
    id: 'skills',
    description: "The owner's skills: which work, which wait and why, one of them to read, and the decision about it (docs/NATIVE_SKILLS.md)",
    prefixes: ['/api/v1/skills'],
    methods: ['GET', 'POST'],
    auth: 'protected',
    validationPolicy: 'schema-validated',
    handler: handleSkillsRoute
  },
  {
    id: 'helper-kinds', description: "The kinds of helper of this folder: which there are, a new or changed one, off and on again (docs/HELPERS.md)",
    prefixes: ['/api/v1/helper-kinds'], methods: ['GET', 'POST'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: handleHelperKindsRoute
  },
  {
    id: 'other-programs', description: 'The other AI programs of this computer that may get one task: the list, a look at one, the signature under it, and one less (docs/HELPERS.md)',
    prefixes: ['/api/v1/other-programs'], methods: ['GET', 'POST'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: handleOtherProgramsRoute
  },
  {
    id: 'setups', description: 'Whole set-ups for chats under one name: the list, a look at a new or changed one, the signature under it, and one less (docs/HELPERS.md)',
    prefixes: ['/api/v1/setups'], methods: ['GET', 'POST'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: handleSetupsRoute
  },
  {
    id: 'schedules', description: 'The plans that ask an AI at set times: the list with its answers, a new or changed plan, and pause, go on, start now and remove (docs/HELPERS.md)',
    prefixes: ['/api/v1/schedules'], methods: ['GET', 'POST'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: handleSchedulesRoute
  },
  {
    id: 'changes', description: "What a chat changed in the files of this folder, for the person of the chat, and putting them back for an owner (docs/AGENT_LOOP_CONTINUITY.md)",
    prefixes: ['/api/v1/changes'], methods: ['GET', 'POST'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: handleChangesRoute
  },
  {
    id: 'copies', description: "Copies of this folder for chats that work side by side: the list and a new one for whoever may start a chat here, and for an owner taking the work over and removing a copy (docs/WORK_IN_A_FOLDER.md)",
    prefixes: ['/api/v1/copies'], methods: ['GET', 'POST'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: handleCopiesRoute
  },
  {
    id: 'folders', description: 'The folders that this computer trusts: what the open one brings along, and the decision of an owner (docs/WORKSPACE_TRUST.md)',
    prefixes: ['/api/v1/folders'], methods: ['GET', 'POST'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: handleFoldersRoute
  },
  {
    id: 'hooks', description: "The hooks of this folder: what runs and when, the programs, the owner's trust in exactly this version, and a try (docs/NATIVE_HOOKS.md)",
    prefixes: ['/api/v1/hooks'], methods: ['GET', 'POST'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: handleHooksRoute
  },
  {
    id: 'key-program', description: "The password program of the owner that AMC asks for a key, in the place of keeping one (docs/KEY_PROGRAM.md)",
    prefixes: ['/api/v1/key-program'], methods: ['POST'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: handleKeyProgramRoute
  },
  {
    id: 'addons', description: "The add-ons an owner looks after: which plugins of Claude Code are here, one from an address, off, on and away (docs/PLUGINS.md)",
    prefixes: ['/api/v1/addons'], methods: ['GET', 'POST'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: handleAddonsRoute
  },
  {
    id: 'bring', description: 'Bringing things over from Claude Code and Codex on this computer: what is there, what a copy would bring, the copy, and taking it back (docs/NATIVE_SKILLS.md)',
    prefixes: ['/api/v1/bring'], methods: ['GET', 'POST'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: handleBringRoute
  },
  {
    id: 'account', description: 'This computer and its people: the way out through the network of a company (docs/COMPANY_NETWORK.md), and the own password',
    prefixes: ['/api/v1/account'], methods: ['GET', 'POST'], auth: 'protected', validationPolicy: 'schema-validated', handler: handleAccountRoute
  },
  {
    id: 'program-passes', description: 'Passes with which a program of the owner can only read: the list, a new one, and the end of one (docs/PROGRAM_PASS.md)',
    prefixes: ['/api/v1/program-passes'], methods: ['GET', 'POST'], auth: 'protected', validationPolicy: 'schema-validated',
    handler: handleProgramPassRoute
  },
  {
    id: 'computer', description: 'The AMC on this computer, for its owner: what AMC can put right by itself (docs/DOCTOR.md)',
    prefixes: ['/api/v1/computer'], methods: ['GET', 'POST'], auth: 'protected', validationPolicy: 'schema-validated', handler: handleComputerRoute
  },
  {
    id: 'about-you', description: "The signed-in person's own file: what they told AMC about themselves, and which AI gets it (docs/ABOUT_YOU.md)",
    prefixes: ['/api/v1/about-you'], methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], auth: 'protected', validationPolicy: 'schema-validated', handler: handleAboutYouRoute
  },
  {
    id: 'instructions', description: 'What the folder of this AMC tells the AIs that work in it: which instruction files count, one to read, and a change by an owner (docs/FOLDER_INSTRUCTIONS.md)',
    prefixes: ['/api/v1/instructions'], methods: ['GET', 'POST', 'PUT'], auth: 'protected', validationPolicy: 'schema-validated', handler: handleInstructionsRoute
  },
  {
    id: 'told', description: 'What the AI was told for one answer in a chat of the signed-in person, read from its signed record (docs/WHAT_AN_AI_WAS_TOLD.md)',
    prefixes: ['/api/v1/told'], methods: ['GET'], auth: 'protected', validationPolicy: 'schema-validated', handler: handleToldRoute
  },
  {
    id: 'keeping', description: 'Records and copies: copies of the workspace, and what an owner decides about how records are kept (docs/BACKUPS.md)',
    prefixes: ['/api/v1/keeping'], methods: ['GET', 'POST'], auth: 'protected', validationPolicy: 'schema-validated', handler: handleKeepingRoute
  },
  {
    id: 'leaves', description: 'Which ways out of this computer are open, and what went out (docs/WHAT_LEAVES.md)',
    prefixes: ['/api/v1/leaves'], methods: ['GET'], auth: 'protected', validationPolicy: 'router-local', handler: handleLeavesRoute
  },
  {
    id: 'surfaces', description: 'The eight product surfaces and A4 as small cards for the chat (docs/CHAT_WITH_AN_AI.md)',
    prefixes: ['/api/v1/surfaces'], methods: ['GET'], auth: 'protected', validationPolicy: 'router-local', handler: handleSurfacesRoute
  },
  {
    id: 'signing-keys', description: 'The public halves of the keys that sign here (docs/KEY_LIFECYCLE.md)',
    prefixes: ['/api/v1/signing-keys'], methods: ['GET'], auth: 'protected', validationPolicy: 'router-local', handler: handleSigningKeysRoute
  },
  {
    id: 'days-summary', description: 'One page about some days, to save and hand on (docs/EVIDENCE_SUMMARY.md)',
    prefixes: ['/api/v1/days-summary'], methods: ['GET'], auth: 'protected', validationPolicy: 'router-local', handler: handleEvidenceSummaryRoute
  },
  {
    id: 'setting-changes', description: 'Who changed which setting of the workspace, from the signed notes (docs/SETTINGS.md)',
    prefixes: ['/api/v1/setting-changes'], methods: ['GET'], auth: 'protected', validationPolicy: 'router-local', handler: handleSettingChangesRoute
  },
  {
    id: 'settings', description: "The signed-in person's own settings of AMC (docs/SETTINGS.md)",
    prefixes: ['/api/v1/settings'], methods: ['GET', 'POST', 'PATCH', 'DELETE'], auth: 'protected', validationPolicy: 'schema-validated', handler: handleSettingsRoute
  },
  {
    id: 'fence',
    description: 'A try of the fence around commands, with three fixed commands, and the downloads of commands (docs/SANDBOX.md)',
    prefixes: ['/api/v1/fence'],
    methods: ['GET', 'POST'],
    auth: 'protected',
    validationPolicy: 'schema-validated',
    handler: handleFenceRoute
  }
];
