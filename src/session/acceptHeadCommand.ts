/** The person command that accepts a changed ledger head. A leaf module: ledgerHeadAnchor and ledgerIdentityTransition import each other, and both read this at load. */
export const ACCEPT_HEAD_COMMAND = "amc session accept-head";
