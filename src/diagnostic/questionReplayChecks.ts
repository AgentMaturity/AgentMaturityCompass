export function isSha256(value: string): boolean {
  return /^[a-f0-9]{64}$/i.test(value);
}

export function isGitSha(value: string): boolean {
  return /^[a-f0-9]{40}$/i.test(value);
}

export function hashPresent(value: string | null): boolean {
  return value !== null && isSha256(value);
}

export function meetsMinimum(value: number | null, minimum: number | null): boolean {
  return value !== null && minimum !== null && value >= minimum;
}
