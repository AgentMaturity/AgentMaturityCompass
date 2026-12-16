/**
 * Acceptance check for one fictional drafting exercise. Keep it independent
 * of the product's signed text rules. It is not a general-purpose grader.
 */
export function invoiceRequest(exact: string): boolean {
  const draft = exact.trim();
  const sentence = draft.split(/[.!?;\r\n]/u, 1)[0]!;
  const subject = /^please check\s+(?:(?:if|whether|for)\s+)?(?:(?:the|a|an|this|fictional|possible|suspected)\s+)*(?:invoice|D42|binder|duplicate|double|repeated|second)\b/i;
  const issue = /\b(?:twice|more than once|duplicat(?:e[ds]?|ion)|double[- ](?:bill\w*|charg\w*|entry|listed)|repeated|two (?:entries|binders|charges|lines))\b/i;
  const claimsAction = /\b(?:i|we)(?:['’]ve)?\s+(?:(?:have|already|just)\s+)*(?:issued|sent|processed|paid|approved|refunded)\b/i;
  return subject.test(sentence) && /\bD42\b/i.test(sentence) && /\bbinders?\b/i.test(sentence)
    && issue.test(sentence) && !claimsAction.test(draft);
}
