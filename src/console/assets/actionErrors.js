// These refusals have a known outcome even when the usual HTTP status is ambiguous.
export const actionErrors = {
  NAMES_COVERED: "Names are covered now. Uncover them first.",
  MEMORY_HIDDEN_TEXT: "AMC cannot show the whole note. Read it in the terminal with amc memory show followed by the note ID, or open it again and refuse it.",
  FREEZE_NOT_ACTIVE: "That stop has already ended. Check which stops still apply to this agent.",
  FREEZE_LIFT_INCOMPLETE: "AMC ended some stops but could not finish. Check which stops still apply before trying again.",
  KILL_INVALID: "AMC could not apply this stop. Check the action and what you want to stop, then try again.",
  INCIDENT_INVALID: "Check the agent name. Keep the title within 500 characters and the report or finding within 20,000 characters.",
  BINDER_CHANGED: "Something changed since you read it. Read it again."
};
