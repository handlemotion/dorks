/** Better Auth may send a comma list of roles; the strongest counts. */
export const isAdminRole = (role: string | null | undefined) => !!role && role.split(',').some((r) => r.trim() === 'owner' || r.trim() === 'admin')
