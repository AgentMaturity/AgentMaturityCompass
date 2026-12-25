import { z } from "zod";
import YAML from "yaml";
import { a4Fail } from "../a4/a4RouterError.js";
import { changed, fileState, incomplete, type ChangePlan } from "../a4/reviewedChange.js";
import { captureRawConfigPairForAsync } from "../config/configSignaturePair.js";
import { captureOrgFiles, orgPairBytes } from "../org/preparedOrgPairs.js";
import { withDeletionGate } from "../residency/deletionGate.js";
import { sha256Hex } from "../utils/hash.js";
import { getVaultSecret, deleteVaultSecret, setVaultSecret } from "../vault/vault.js";
import { integrationsConfigSchema } from "./integrationSchema.js";
import { assertConnectorConfigGeneration, integrationsConfigPath, loadVerifiedIntegrationsConfig } from "./integrationStore.js";
import { openIntegrationQueueDb } from "./integrationQueueDb.js";

const pendingKey = "connection-history/channel-write";
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const recovery = z.strictObject({
  reviewId:z.string().uuid(), id:z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/), before:hash.nullable(),
  oldSignature:hash.nullable(), after:hash, added:hash.nullable(), detach:hash.nullable(), disconnect:z.boolean()
});
const digest = (value: Buffer | null) => value === null ? null : sha256Hex(value);
type Intent = z.infer<typeof recovery>;

export function startChannelWrite(workspace: string, intent: Intent) {
  const value = JSON.stringify(recovery.parse(intent));
  setVaultSecret(workspace, pendingKey, value, null);
  return function current() {
    if (getVaultSecret(workspace,pendingKey) !== value) changed();
  };
}

function pairState(workspace: string) {
  const path = integrationsConfigPath(workspace), sig = path + ".sig";
  const identities = [fileState(workspace,path),fileState(workspace,sig)];
  const previous = captureOrgFiles([path,sig],workspace);
  const bytes = orgPairBytes(previous,path);
  return {path, sig, identities, previous, bytes, body:digest(bytes), signature:digest(orgPairBytes(previous,sig))};
}

// Never erase a newly saved credential just because publication of the second file was interrupted.
export function finishChannelWrite(workspace: string, reviewId: string, check: () => void): boolean {
  check();
  const value = getVaultSecret(workspace,pendingKey);
  if (!value) return incomplete();
  const intent = recovery.parse(JSON.parse(value));
  if (intent.reviewId !== reviewId) return changed();
  const pair = pairState(workspace);
  const saved = pair.body === intent.after;
  if (saved) {
    const config = loadVerifiedIntegrationsConfig(workspace);
    assertConnectorConfigGeneration(workspace, config.integrations.connectorGeneration, intent.after);
    if (intent.disconnect) {
      const db = openIntegrationQueueDb(workspace);
      try {
        const now = Date.now();
        db.prepare("UPDATE integration_delivery_queue SET state='DEAD_LETTER', last_error='CHANNEL_REMOVED', dead_letter_ts=?, updated_ts=? WHERE state='PENDING' AND channel_id=?").run(now,now,intent.id);
      } finally { db.close(); }
    }
  } else if (pair.body !== intent.before || pair.signature !== intent.oldSignature) return incomplete();
  check();
  const remove = saved ? intent.detach : intent.added;
  // A legal hold keeps a credential that would go. The note of the running change is AMC's own, and a change that removes nothing always ends.
  if (remove) withDeletionGate({ workspace, executor: "connections.finish", target: { kind: "token-vault" } }, () => {
    check();
    const slot = "integrations/" + intent.id + "/credential", stored = getVaultSecret(workspace,slot);
    if (stored !== null && (sha256Hex(stored) !== remove || !deleteVaultSecret(workspace,slot,stored))) return incomplete();
  });
  if (!deleteVaultSecret(workspace,pendingKey,value)) return incomplete();
  return saved;
}

/** Recovery itself is reviewed. No signing, cleanup, test message or change of the requested subscription during a preview. */
export function channelRecovery(workspace: string): ChangePlan | null {
  const value = getVaultSecret(workspace,pendingKey);
  if (!value) return null;
  const intent = recovery.parse(JSON.parse(value)), pair = pairState(workspace);
  const saved = pair.body === intent.after;
  const sign = saved && pair.signature === intent.oldSignature;
  if (!saved && (pair.body !== intent.before || pair.signature !== intent.oldSignature)) return incomplete();
  if (saved && !sign) loadVerifiedIntegrationsConfig(workspace);
  const files = [{path:pair.sig, operation:sign ? "sign" : "check", beforeSha256:pair.signature, afterSha256:sign ? null : pair.signature,
    diff:sign ? "Finish signing the previously approved message settings." : "Check the previously approved message settings."}];
  return { identities:pair.identities, display:{op:"recover",id:intent.id,files,
    warnings:["A previous save stopped early. Finish that save first, then review your new change.",
      ...(intent.disconnect && saved ? ["Cancel waiting messages and detach this channel’s credential."] : []),
      ...(!saved && intent.added ? ["Remove the unused credential."] : [])]},
    async publish(check) {
      function current() {
        check();
        if (getVaultSecret(workspace,pendingKey) !== value) changed();
        if (intent.added && saved) {
          const secret = getVaultSecret(workspace,"integrations/" + intent.id + "/credential");
          if (!secret || sha256Hex(secret) !== intent.added) changed();
        }
      }
      current();
      if (JSON.stringify(pairState(workspace).identities) !== JSON.stringify(pair.identities)) return changed();
      if (sign && pair.bytes) {
        const config = integrationsConfigSchema.parse(YAML.parse(pair.bytes.toString()));
        if (!config.integrations.connectorGeneration) throw a4Fail(409,"UNTRUSTED","AMC cannot verify this save.");
        const prepared = await captureRawConfigPairForAsync(workspace,pair.path,undefined,{previous:pair.previous,beforePublish:current}).prepare();
        current();
        if (prepared.digestSha256 !== intent.after) return changed();
        assertConnectorConfigGeneration(workspace,config.integrations.connectorGeneration,intent.after);
        prepared.publish();
        prepared.assertCurrent();
      }
      return {id:intent.id, recovered:true, saved:finishChannelWrite(workspace,intent.reviewId,current),test:null};
    } };
}
