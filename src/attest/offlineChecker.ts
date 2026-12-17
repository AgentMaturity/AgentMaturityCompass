/** Browser-only entry for the self-contained evidence checker. Keep dependencies free of Node, storage and network access. */
export * from "./runManifestSchema.js";
export { replayReplyAttachment, unpackReplyFile } from "./replyEvidence.js";
export { PRACTICE_PAYLOAD, describeInboxReplay, prepareInboxReplay, unpackPracticeFile } from "../diagnostic/practice/evidence.js";
export { compareGuidedRuns } from "./compareGuidedRuns.js";
export { stationProof, stationType, replayBoard } from "../assurance/stationBoard.js";
