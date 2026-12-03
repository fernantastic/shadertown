export function effectiveRole(alias: "u" | "publisher"): string {
  return `COALESCE(${alias}.role_override, ${alias}.role)`;
}
