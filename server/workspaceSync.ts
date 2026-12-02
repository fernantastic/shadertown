import { approvedAtprotoDids, restoreWorkspaceSession, type AtprotoAuthEnv } from "./atprotoAuth";
import { membershipSpace, openWorkspace, spaceRequest, SpaceRequestError, workspaceCollection } from "./atprotoSpaces";
import { importSpacesKey, sealSpacesData, toBase64, unsealSpacesData } from "./spacesCrypto";
import { exportLeaseColumns, isWorkspaceTable, workspaceTables, type WorkspaceTable } from "./workspaceTables";
import type { OAuthSession } from "@atproto/oauth-client";

type QueueEntry = { table_name: WorkspaceTable; row_key: string; version: string };
type Workspace = Awaited<ReturnType<typeof openWorkspace>>;
type ColumnValue = string | number | null | { base64: string };
type WorkspaceData = Record<string, ColumnValue>;
type WorkspaceBlob = { $type: "blob"; ref: { $link: string }; mimeType: string; size: number };
type WorkspaceRecord = {
  $type: typeof workspaceCollection;
  version: 1;
  table: WorkspaceTable;
  key: string;
} & ({ data: string; blob?: never } | { data?: never; blob: WorkspaceBlob });

const syncBatchSize = 12;
const maxInlineBytes = 16_000;

export async function connectWorkspace(
  env: AtprotoAuthEnv,
  grant: { session: OAuthSession; origin: string; sealed: string },
) {
  const { DB: db } = env;
  const { session, origin, sealed } = grant;
  const { space, repo } = await openWorkspace(session, true);
  const existing = await db.prepare("SELECT space, origin FROM atproto_workspace_sync WHERE id = 1")
    .first<{ space: string; origin: string }>();
  if (existing && (existing.space !== space || existing.origin !== origin)) {
    throw new Error("This database is already linked to another AT Protocol workspace");
  }
  if (!existing) {
    try {
      const current = await spaceRequest<{ records: unknown[] }>(session, "com.atproto.space.listRecords", {
        params: { space, repo, collection: workspaceCollection, limit: "1", excludeValues: "true" },
      });
      if (current.records.length) throw new Error("Restore the existing AT Protocol workspace before linking a fresh database");
    } catch (error) {
      if (!(error instanceof SpaceRequestError) || error.code !== "RepoNotFound") throw error;
    }
    const membership = membershipSpace(env.ATPROTO_MEMBERSHIP_DID);
    if (env.ATPROTO_MEMBERSHIP_REQUIRED === "false" && membership?.spaceDid === session.did) {
      const dids = [...new Set(approvedAtprotoDids(env))].filter(did => did !== session.did);
      for (let index = 0; index < dids.length; index += 100) {
        const members = dids.slice(index, index + 100).map(did => ({ did, read: true, write: false }));
        await spaceRequest(session, "com.atproto.memberspace.putMembers", {
          json: { space: membership.toString(), members },
        });
      }
    }
  }
  await db.batch([
    ...Object.entries(workspaceTables).map(([table, columns]) =>
      db.prepare(`INSERT INTO atproto_workspace_outbox (table_name, row_key)
        SELECT ?, json_array(${columns.join(", ")}) FROM ${table}
        WHERE NOT EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1)
        ON CONFLICT (table_name, row_key) DO NOTHING`).bind(table),
    ),
    db.prepare("INSERT INTO atproto_workspace_sync (id, space, origin) VALUES (1, ?, ?) ON CONFLICT (id) DO NOTHING")
      .bind(space, origin),
    db.prepare(`INSERT INTO atproto_workspace_session (origin, did, payload)
      SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM atproto_workspace_sync WHERE id = 1 AND space = ? AND origin = ?)
      ON CONFLICT (origin, did) DO UPDATE SET payload = excluded.payload`).bind(origin, session.did, sealed, space, origin),
  ]);
  const bound = await db.prepare("SELECT 1 AS bound FROM atproto_workspace_sync WHERE id = 1 AND space = ? AND origin = ?")
    .bind(space, origin).first();
  if (!bound) throw new Error("This database is already linked to another AT Protocol workspace");
}

async function currentRow(db: D1Database, entry: QueueEntry): Promise<WorkspaceData | null> {
  const table = entry.table_name;
  if (!isWorkspaceTable(table)) throw new Error("Unknown workspace table");
  const columns = workspaceTables[table];
  const key: unknown = JSON.parse(entry.row_key);
  if (!Array.isArray(key) || key.length !== columns.length || key.some(part => typeof part !== "string" && typeof part !== "number")) {
    throw new Error("Invalid workspace row key");
  }
  const row = await db.prepare(`SELECT * FROM ${table} WHERE ${columns.map(column => `${column} = ?`).join(" AND ")}`)
    .bind(...key).first<Record<string, string | number | null | number[] | ArrayBuffer>>();
  if (!row) return null;
  if (table === "showcase_video_exports") {
    for (const column of exportLeaseColumns) delete row[column];
  }
  return Object.fromEntries(Object.entries(row).map(([column, value]) => {
    if (value instanceof ArrayBuffer) return [column, { base64: toBase64(new Uint8Array(value)) }];
    if (Array.isArray(value)) return [column, { base64: toBase64(Uint8Array.from(value)) }];
    return [column, value];
  }));
}

async function recordKey(table: WorkspaceTable, key: string) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${table}:${key}`));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

function blobLabel(space: string, rkey: string) {
  return `shadertown-workspace-row:${space}:${rkey}`;
}

async function syncRow(
  db: D1Database, session: OAuthSession, workspace: Workspace, encryptionKey: CryptoKey, entry: QueueEntry,
) {
  const row = await currentRow(db, entry);
  const rkey = await recordKey(entry.table_name, entry.row_key);
  const target = { ...workspace, collection: workspaceCollection, rkey };
  if (!row) {
    try {
      await spaceRequest(session, "com.atproto.space.deleteRecord", { json: target });
    } catch (error) {
      if (!(error instanceof SpaceRequestError) || !["RecordNotFound", "RepoNotFound"].includes(error.code)) throw error;
    }
  } else {
    const data = JSON.stringify(row);
    const info = { $type: workspaceCollection, version: 1, table: entry.table_name, key: entry.row_key } as const;
    let record: WorkspaceRecord;
    if (new TextEncoder().encode(data).length <= maxInlineBytes) {
      record = { ...info, data };
    } else {
      const binary = await sealSpacesData(encryptionKey, blobLabel(workspace.space, rkey), data);
      const { blob } = await spaceRequest<{ blob: WorkspaceBlob }>(session, "com.atproto.repo.uploadBlob", { binary });
      record = { ...info, blob };
    }
    await spaceRequest(session, "com.atproto.space.putRecord", { json: { ...target, record } });
  }
  // An edit committed during the remote write is still queued under its newer version.
  await db.prepare("DELETE FROM atproto_workspace_outbox WHERE table_name = ? AND row_key = ? AND version = ?")
    .bind(entry.table_name, entry.row_key, entry.version).run();
}

export async function syncWorkspace(env: AtprotoAuthEnv, origin = env.ATPROTO_ORIGIN) {
  if (!origin || !env.ATPROTO_STORAGE_KEY || !env.ATPROTO_ADMIN_DID) return;
  const { DB: db } = env;
  const lease = crypto.randomUUID();
  const state = await db.prepare(`UPDATE atproto_workspace_sync SET lease = ?, lease_until = unixepoch() + 120
    WHERE id = 1 AND origin = ? AND lease_until <= unixepoch() AND retry_after <= unixepoch()
      AND EXISTS (SELECT 1 FROM atproto_workspace_outbox)
    RETURNING space`).bind(lease, origin).first<{ space: string }>();
  if (!state) return;
  let retry = 0;
  let failure: string | null = null;
  const deadline = Date.now() + 50_000;
  try {
    const session = await restoreWorkspaceSession(origin, env);
    const workspace = await openWorkspace(session);
    if (state.space !== workspace.space) throw new Error("Workspace authority changed");
    const encryptionKey = await importSpacesKey(env.ATPROTO_STORAGE_KEY);
    const { results } = await db.prepare(`SELECT table_name, row_key, version FROM atproto_workspace_outbox
      ORDER BY queued_at, rowid LIMIT ?`).bind(syncBatchSize).all<QueueEntry>();
    for (const entry of results) {
      if (Date.now() >= deadline) break;
      await syncRow(db, session, workspace, encryptionKey, entry);
    }
  } catch (cause) {
    retry = 60;
    failure = cause instanceof SpaceRequestError ? cause.message : "Workspace sync failed. Check the configuration and authorize the admin handle again.";
  } finally {
    await db.prepare(`UPDATE atproto_workspace_sync
      SET lease = NULL, lease_until = 0, last_error = ?, retry_after = unixepoch() + ?
      WHERE id = 1 AND lease = ?`).bind(failure, retry, lease).run();
  }
}

export async function workspaceStatus(db: D1Database, origin: string) {
  return db.prepare(`SELECT space, last_error AS lastError, lease_until AS leaseUntil,
    (SELECT COUNT(*) FROM atproto_workspace_outbox) AS pending
    FROM atproto_workspace_sync WHERE id = 1 AND origin = ?`).bind(origin).first();
}

export async function exportWorkspacePage(env: AtprotoAuthEnv, origin: string, cursor: string | null, revision: string | null) {
  if (!env.ATPROTO_STORAGE_KEY) throw new Error("AT Protocol workspace is not configured");
  const { DB: db } = env;
  const lease = crypto.randomUUID();
  const active = await db.prepare(`UPDATE atproto_workspace_sync SET lease = ?, lease_until = unixepoch() + 120
    WHERE id = 1 AND origin = ? AND lease_until <= unixepoch()
      AND NOT EXISTS (SELECT 1 FROM atproto_workspace_outbox)
    RETURNING space`).bind(lease, origin).first<{ space: string }>();
  if (!active) throw new Error("Workspace is unavailable or has pending changes. Wait for sync to finish and try the export again.");
  try {
    const session = await restoreWorkspaceSession(origin, env);
    const workspace = await openWorkspace(session);
    if (active.space !== workspace.space) throw new Error("Workspace authority changed");
    const { commit } = await spaceRequest<{ commit: { rev: string } }>(session, "com.atproto.space.getLatestCommit", {
      params: workspace,
    });
    if ((cursor && !revision) || (revision && revision !== commit.rev)) {
      throw new Error("Workspace changed during export. Start the export again.");
    }
    const result = await spaceRequest<{ records: { rkey: string; value: WorkspaceRecord }[]; cursor?: string }>(
      session,
      "com.atproto.space.listRecords",
      { params: { ...workspace, collection: workspaceCollection, limit: "4", ...(cursor ? { cursor } : {}) } },
    );
    const key = await importSpacesKey(env.ATPROTO_STORAGE_KEY);
    const rows = [];
    for (const { rkey, value } of result.records) {
      if (value?.$type !== workspaceCollection || value.version !== 1 || !isWorkspaceTable(value.table)
        || typeof value.key !== "string" || rkey !== await recordKey(value.table, value.key)) {
        throw new Error("Invalid Shadertown workspace record");
      }
      let data: string;
      if (typeof value.data === "string") {
        data = value.data;
      } else {
        const cid = value.blob?.ref?.$link;
        if (!cid) throw new Error("Missing workspace row data");
        const params = new URLSearchParams({ ...workspace, cid });
        const response = await session.fetchHandler(`/xrpc/com.atproto.space.getBlob?${params}`, { redirect: "manual" });
        if (!response.ok) throw new Error("Unable to read workspace row blob");
        data = await unsealSpacesData(key, blobLabel(workspace.space, rkey), await response.arrayBuffer());
      }
      rows.push({ table: value.table, key: value.key, row: JSON.parse(data) as WorkspaceData });
    }
    const current = await spaceRequest<{ commit: { rev: string } }>(session, "com.atproto.space.getLatestCommit", {
      params: workspace,
    });
    if (current.commit.rev !== commit.rev) throw new Error("Workspace changed during export. Start the export again.");
    return { space: workspace.space, origin, revision: commit.rev, rows, cursor: result.cursor };
  } finally {
    await db.prepare("UPDATE atproto_workspace_sync SET lease = NULL, lease_until = 0 WHERE id = 1 AND lease = ?")
      .bind(lease).run();
  }
}
