/** Notifications whose payload names this screening. Other specs share the admin's list. */
export function notesForShare<T extends { payload?: { shareId?: string } }>(
  items: readonly T[],
  shareId: string,
): T[] {
  return items.filter((item) => item.payload?.shareId === shareId);
}
