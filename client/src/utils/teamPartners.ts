/** Who a chore's Team up can invite: the server's list on someone's own chore, else everyone but you or the chore's assignees */
export function teamPartners<U extends { id: number }>(users: U[] | null | undefined, me: number | undefined,
  task: { effectiveAssignedUserIds?: number[] | null; teamUp?: { partners?: number[] | null } | null }): U[] {
  const others = (users ?? []).filter((u) => u.id !== me);
  const partners = task.teamUp?.partners;
  if (partners) return others.filter((u) => partners.includes(u.id));
  const assigned = task.effectiveAssignedUserIds ?? [];
  return others.filter((u) => assigned.length === 0 || assigned.includes(u.id));
}
