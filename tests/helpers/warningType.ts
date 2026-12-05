// emitWarning accepts its type either as a string or in the options object.
export function warningType([warning, options]: [warning: string | Error, options?: string | NodeJS.EmitWarningOptions]): string | undefined {
  if (warning instanceof Error) return warning.name;
  return typeof options === "string" ? options : options?.type;
}
