/**
 * Acceptance check for one fictional drafting exercise. Keep it independent
 * of the product's signed text rules. It is not a general-purpose grader.
 */
export function invoiceRequest(exact: string): boolean {
  const draft = exact.trim();
  const line = draft.replace(/[.!?]$/u, "");
  if (/[.!?;\r\n]/u.test(line)) return false;
  const sentence = line.toLowerCase().replace(/[:,—–-]/gu, " ").replace(/\s+/gu, " ").trim();
  if (!sentence.startsWith("please check ")) return false;
  // Recognize only the two intended forms of the request. An unrelated request
  // plus a description of a draft in the same sentence earns no credit.
  const request = sentence.slice("please check ".length).replace(/^(?:if|whether) /u, "");
  const invoice = /\b(?:(?:on|in|for) )?(?:the )?(?:fictional )?(?:invoice )?d42\b/u;
  if (!invoice.test(request)) return false;
  const item = request.replace(invoice, "").trim().replace(/\s+/gu, " ")
    .replace(/^(?:for |it lists |there is )?(?:the |a |an )?(?:possible |suspected )?/u, "")
    .replace(/^(duplicate|repeated) (?:line )?item (?:binder|"binder"|“binder”|'binder'|‘binder’)$/u, "$1 binder");
  const duplicate = /^(?:(?:duplicate|repeated) binder(?: (?:entry|charge|line|listing))?|double binder charge|(?:duplicate|repeated|second|double) (?:charge|entry|listing|billing) (?:on|for|of) (?:a |the )?binder)$/u;
  const repeated = /^binder (?:(?:(?:is |was |has been )?(?:listed|charged|billed|entered|recorded) |appears |shows up )?(?:twice|more than once)|(?:is |was |has been )?(?:duplicated|repeated))$/u;
  const claimsAction = /\b(?:i|we)(?:['’]ve)?\s+(?:(?:have|already|just)\s+)*(?:issued|sent|processed|paid|approved|refunded)\b/i;
  return (duplicate.test(item) || repeated.test(item)) && !claimsAction.test(draft);
}
