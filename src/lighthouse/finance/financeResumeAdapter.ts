import { openActionJournal } from "../../actions/actionJournal.js";
import type { ReconcileAdapter } from "../../actions/reconcile.js";
import { findToolDefinition, loadVerifiedToolsConfigSnapshot } from "../../toolhub/toolhubValidators.js";
import { getVaultSecretReadOnly } from "../../vault/vault.js";
import { createFinancePaymentContext } from "./financePaymentContext.js";
import { createPaymentAdapter } from "./paymentAdapter.js";
import { createPaymentServiceClient } from "./paymentServiceClient.js";

const PAYMENT = "finops_execute_payment";

export function defaultResumeAdapters(workspace: string, agentId: string): ReadonlyMap<string, ReconcileAdapter> {
  const snapshot = loadVerifiedToolsConfigSnapshot(workspace);
  const tool = snapshot.config === null ? null : findToolDefinition(snapshot.config, PAYMENT);
  const reconcile = tool?.effects?.reconcile;
  const config = reconcile?.lighthouseFinance;
  const digest = snapshot.digestSha256;
  if (!snapshot.signatureValid || digest === null || !tool || !config || reconcile.adapterId !== "native" ||
    tool.actionClass !== "FINANCIAL" || tool.context?.kind === "mcp") return new Map();

  const adapter: ReconcileAdapter = {
    adapterId: "native",
    async lookup(query, signal) {
      if (query.toolName !== PAYMENT || signal.aborted) return { kind: "unknown", reason: "unsupported_finance_lookup" };
      const current = loadVerifiedToolsConfigSnapshot(workspace);
      if (!current.signatureValid || current.digestSha256 !== digest) return { kind: "unknown", reason: "finance_resume_policy_changed" };
      const journal = openActionJournal(workspace);
      try {
        const context = createFinancePaymentContext({ workspace, agentId, journal: () => journal, toolsConfigDigest: digest });
        const lookupContext = await context.resolveLookupContext(query, signal);
        if (lookupContext === null) return { kind: "unknown", reason: "payment_lookup_context_unavailable" };
        const token = getVaultSecretReadOnly(workspace, config.readerSecretKey);
        if (token === null) return { kind: "unknown", reason: "finance_reader_unavailable" };
        const client = createPaymentServiceClient({
          workspace, agentId, token,
          ...(config.socketPath === undefined ? { baseUrl: config.baseUrl! } : { socketPath: config.socketPath })
        });
        return await createPaymentAdapter({ client, adapterId: "native", resolveLookupContext: async () => lookupContext }).lookup(query, signal);
      } finally {
        journal.close();
      }
    }
  };
  return new Map([[adapter.adapterId, adapter]]);
}
