/** The label the Users row and the account menu both show for assigned roles. */
export function assignedRoleLabel(roles: readonly { name: string }[] | null | undefined): string {
  if (!roles || roles.length === 0) return 'No role';
  return roles.map((role) => role.name).join(', ');
}
