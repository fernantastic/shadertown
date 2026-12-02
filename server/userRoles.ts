export function effectiveRole(alias: "u" | "publisher"): string {
  return `CASE WHEN ${alias}.atproto_did = ? THEN 'admin' ELSE COALESCE(${alias}.role_override, ${alias}.role) END`;
}
