/** What a passport says about itself, in the words of the card beside the chat (src/surfaces/read/passport.ts). */
const SAYS = { VERIFIED: ["status-ok", "Backed by checked records"], INFORMATIONAL: ["status-warn", "For information only"], UNTRUSTED: ["status-bad", "Not to be trusted"] };

export function renderBadgeChip({ status }) {
  const [look, words] = Object.hasOwn(SAYS, status) ? SAYS[status] : SAYS.UNTRUSTED;
  return `<span class="${look}">${words}</span>`;
}
