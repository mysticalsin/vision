/** True when the visible mapping version is the one this save wrote. */
export function versionCheckMatches(visible: number, expected: number): boolean {
  return visible === expected;
}
