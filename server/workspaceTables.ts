// Parent tables come first so a workspace export can be restored with foreign keys enabled.
export const workspaceTables = {
  sections: ["id"],
  users: ["id"],
  class_values: ["name"],
  category_order: ["name"],
  sketches: ["id"],
  sketch_revisions: ["id"],
  sketch_aliases: ["alias"],
  sketch_provenance: ["sketch_id", "depth"],
  multiuser_rooms: ["id"],
  demos: ["id"],
  demo_revisions: ["id"],
  demo_aliases: ["alias"],
  showcase_config: ["id"],
  showcase_video_exports: ["demo_id"],
} as const;

export type WorkspaceTable = keyof typeof workspaceTables;

export function isWorkspaceTable(value: string): value is WorkspaceTable {
  return Object.hasOwn(workspaceTables, value);
}

// Upload and renderer leases are operational secrets with a lifetime tied to the current deployment.
export const exportLeaseColumns = ["lease", "expires", "leased_revision", "master_token", "master_expires"];
