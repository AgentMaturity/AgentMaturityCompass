/** A stored run read refusal with a message safe to show to the caller. */
export class RunReportReadError extends Error {
  constructor(readonly statusCode: 400 | 404 | 409, message: string) {
    super(message);
  }
}
