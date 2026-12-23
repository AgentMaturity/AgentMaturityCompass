/** The person command that accepts a changed ledger head. A leaf module: ledgerHeadAnchor and ledgerIdentityTransition import each other, and both read this at load. */
export const ACCEPT_HEAD_COMMAND = "amc session accept-head";
export const STORE_RECOVERY = `If you restored the store on purpose or accepted a repair, run ${ACCEPT_HEAD_COMMAND} --reason "<why>" yourself in a terminal with the vault passphrase or an owner sign-in.`;
