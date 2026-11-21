export function demoSketchCondition(owner: string): string {
  return `(k.owner_id = ${owner} OR (k.editable_by != 'everyone' AND (k.visibility = 'professor' OR (k.visibility = 'class' AND k.section_id = (SELECT section_id FROM users WHERE id = ${owner})))))`;
}

export const demoSketchWhere = demoSketchCondition("?");

export async function allowedDemoSketches(db: D1Database, userId: string, ids: string[]): Promise<Set<string>> {
  const allowed = new Set<string>();
  for (let offset = 0; offset < ids.length; offset += 80) {
    const batch = ids.slice(offset, offset + 80);
    const rows = await db.prepare(`SELECT k.id FROM sketches k WHERE ${demoSketchWhere} AND k.id IN (${batch.map(() => "?").join(",")})`)
      .bind(userId, userId, ...batch).all<{ id: string }>();
    for (const row of rows.results) allowed.add(row.id);
  }
  return allowed;
}
