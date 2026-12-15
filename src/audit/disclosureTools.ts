/** Stable tool identities in signed approval records. */
export const FULL_REPORT_EXPORT = "audit.binder.export";
export const SELECTED_REPORT_EXPORT = "audit.request.fulfill";

export function isReportDisclosure(toolName: string) {
  return toolName === FULL_REPORT_EXPORT || toolName === SELECTED_REPORT_EXPORT;
}
