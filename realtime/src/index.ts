import * as Y from "yjs";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as syncProtocol from "y-protocols/sync";
import { effectiveRole } from "../../server/userRoles";

interface Env {
  DB: D1Database;
  ATPROTO_ADMIN_DID?: string;
}

interface SocketInfo {
  sessionHash: string;
  reauthorizeAt: number;
  userId: string;
  name: string;
  color: string;
  clients: Record<string, number>;
}

const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;
const MESSAGE_QUERY_AWARENESS = 3;
const SNAPSHOT_INTERVAL = 5 * 60 * 1000;

function colorFor(value: string): string {
  let hash = 0;
  for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
  const hue = Math.abs(hash) % 360;
  return `hsl(${hue} 72% 62%)`;
}

function awarenessMessage(update: Uint8Array): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
  encoding.writeVarUint8Array(encoder, update);
  return encoding.toUint8Array(encoder);
}

function trustedAwareness(update: Uint8Array, info: SocketInfo): Uint8Array {
  const decoder = decoding.createDecoder(update);
  const encoder = encoding.createEncoder();
  const count = decoding.readVarUint(decoder);
  encoding.writeVarUint(encoder, count);
  for (let i = 0; i < count; i++) {
    const clientId = decoding.readVarUint(decoder);
    const clock = decoding.readVarUint(decoder);
    const encodedState = decoding.readVarString(decoder);
    let state = JSON.parse(encodedState) as Record<string, unknown> | null;
    if (state) state = { ...state, user: { id: info.userId, name: info.name, color: info.color } };
    encoding.writeVarUint(encoder, clientId);
    encoding.writeVarUint(encoder, clock);
    encoding.writeVarString(encoder, JSON.stringify(state));
    info.clients[String(clientId)] = clock;
  }
  return encoding.toUint8Array(encoder);
}

function removedAwareness(info: SocketInfo): Uint8Array | null {
  const entries = Object.entries(info.clients);
  if (!entries.length) return null;
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, entries.length);
  for (const [clientId, clock] of entries) {
    encoding.writeVarUint(encoder, Number(clientId));
    encoding.writeVarUint(encoder, clock + 1);
    encoding.writeVarString(encoder, "null");
  }
  return awarenessMessage(encoding.toUint8Array(encoder));
}

async function sha256(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export class MultiuserRoom {
  private syncRecipients: Map<WebSocket, boolean> | null = null;
  private doc = new Y.Doc();
  private roomId = "";
  private version = 0;
  private lastEditorId = "";
  private dirty = false;
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private ready: Promise<void>;

  constructor(private ctx: DurableObjectState, private env: Env) {
    this.ready = this.ctx.blockConcurrencyWhile(async () => {
      const stored = await this.ctx.storage.get(["roomId", "ydoc", "dirty", "version", "lastEditorId"]);
      this.roomId = String(stored.get("roomId") ?? "");
      this.version = Number(stored.get("version") ?? 0);
      this.lastEditorId = String(stored.get("lastEditorId") ?? "");
      this.dirty = stored.get("dirty") === true;
      const state = stored.get("ydoc");
      if (state instanceof ArrayBuffer) Y.applyUpdate(this.doc, new Uint8Array(state), this);
      this.doc.on("update", (update: Uint8Array, origin: unknown) => this.onDocumentUpdate(update, origin));
    });
  }

  private async roomAccess(): Promise<Map<WebSocket, boolean>> {
    const sockets = this.ctx.getWebSockets();
    const now = Date.now();
    const sessions = sockets.map(socket => socket.deserializeAttachment() as SocketInfo | null);
    const hashes = sessions.filter(info => info && info.reauthorizeAt > now).map(info => info!.sessionHash);
    const permissions = new Map<string, { user_id: string; writable: number }>();
    if (hashes.length) {
      const native = this.roomId.startsWith("space~");
      if (native) {
        const { results } = await this.env.DB.prepare(`
          SELECT a.session_hash, a.did, a.writable
          FROM studio_room_access a JOIN atproto_studio_sessions s
            ON s.token_hash = a.session_hash AND s.did = a.did
          WHERE a.room_id = ? AND a.session_hash IN (SELECT value FROM json_each(?))
            AND a.expires_at > unixepoch() AND s.expires_at > unixepoch()
        `).bind(this.roomId, JSON.stringify(hashes)).all<{ session_hash: string; did: string; writable: number }>();
        for (const row of results) permissions.set(row.session_hash, { user_id: row.did, writable: row.writable });
      } else {
      const result = await this.env.DB.prepare(
        `SELECT s.token_hash, s.user_id, (k.owner_id = u.id OR (${effectiveRole("u")}) <> 'visitor') AS writable
         FROM sessions s JOIN users u ON u.id = s.user_id
         JOIN multiuser_rooms r ON r.id = ? JOIN sketches k ON k.id = r.sketch_id
         WHERE s.token_hash IN (SELECT value FROM json_each(?)) AND s.expires_at > ?
           AND r.archived_at IS NULL AND k.deleted_at IS NULL AND k.editable_by = 'everyone'
           AND (k.owner_id = u.id OR (${effectiveRole("u")}) = 'admin'
                OR k.section_id IS NULL OR k.section_id = u.section_id)`,
      ).bind(this.env.ATPROTO_ADMIN_DID ?? null, this.roomId, JSON.stringify(hashes), new Date(now).toISOString(), this.env.ATPROTO_ADMIN_DID ?? null)
        .all<{ token_hash: string; user_id: string; writable: number }>();
      for (const row of result.results) permissions.set(row.token_hash, row);
      }
    }
    const access = new Map<WebSocket, boolean>();
    sockets.forEach((socket, index) => {
      const info = sessions[index];
      const permission = info && permissions.get(info.sessionHash);
      if (permission && info && info.reauthorizeAt > now && permission.user_id === info.userId) {
        access.set(socket, Boolean(permission.writable));
      } else if (socket.readyState === WebSocket.OPEN) {
        socket.close(4403, "Reconnect to authorize");
      }
    });
    return access;
  }

  private sendToRoom(access: Map<WebSocket, boolean>, message: Uint8Array, except?: WebSocket): void {
    for (const socket of access.keys()) {
      if (socket !== except && socket.readyState === WebSocket.OPEN) socket.send(message);
    }
  }

  private async initialize(roomId: string): Promise<void> {
    if (this.roomId) {
      if (this.roomId !== roomId) throw new Error("Room mismatch");
      return;
    }
    const revision = await this.env.DB.prepare(
      `SELECT k.saved_revision_id, k.title, k.note, k.category, k.class, k.section_id, k.visibility,
               x.shader_frag, x.tweaks_json
       FROM multiuser_rooms r
       JOIN sketches k ON k.id = r.sketch_id
       JOIN sketch_revisions x ON x.id = k.saved_revision_id
       WHERE r.id = ? AND r.archived_at IS NULL`,
    ).bind(roomId).first<{
      title: string;
      note: string;
      category: string;
      class: string;
      section_id: string | null;
      visibility: string;
      shader_frag: string;
      tweaks_json: string;
    }>();
    if (!revision) throw new Error("Room not found");
    this.roomId = roomId;
    this.doc.transact(() => {
      this.doc.getText("shader").insert(0, revision.shader_frag);
      this.doc.getMap("room").set("tweaks", revision.tweaks_json);
      this.doc.getMap("room").set("metadata", JSON.stringify({
        title: revision.title,
        note: revision.note,
        category: revision.category,
        className: revision.class,
        sectionId: revision.section_id,
        visibility: revision.visibility,
      }));
    }, this);
    await this.ctx.storage.put({
      roomId,
      ydoc: Y.encodeStateAsUpdate(this.doc).buffer,
      dirty: false,
      version: this.version,
      lastEditorId: "",
    });
  }

  private onDocumentUpdate(update: Uint8Array, origin: unknown): void {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_SYNC);
    syncProtocol.writeUpdate(encoder, update);
    if (origin instanceof WebSocket && this.syncRecipients) this.sendToRoom(this.syncRecipients, encoding.toUint8Array(encoder), origin);
    if (origin === this) return;
    this.version++;
    this.dirty = true;
    if (origin instanceof WebSocket) this.lastEditorId = (origin.deserializeAttachment() as SocketInfo | null)?.userId ?? this.lastEditorId;
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.ctx.waitUntil(this.persist());
    }, 1000);
  }

  private async persist(): Promise<void> {
    if (!this.dirty) return;
    await this.ctx.storage.put({
      ydoc: Y.encodeStateAsUpdate(this.doc).buffer,
      dirty: true,
      version: this.version,
      lastEditorId: this.lastEditorId,
    });
    if (!this.roomId.startsWith("space~") && await this.ctx.storage.getAlarm() === null) await this.ctx.storage.setAlarm(Date.now() + SNAPSHOT_INTERVAL);
  }

  private async snapshot(kind: "autosave" | "manual" = "autosave"): Promise<void> {
    await this.persist();
    if (!this.roomId || (kind === "autosave" && !this.dirty)) return;
    const shader = this.doc.getText("shader").toString();
    const tweaks = String(this.doc.getMap("room").get("tweaks") ?? "{}");
    const contentHash = await sha256(`${shader}\u0000${tweaks}`);
    const current = await this.env.DB.prepare(
       `SELECT k.id AS sketch_id, k.owner_id, k.current_revision_id, x.content_hash
       FROM multiuser_rooms r
       JOIN sketches k ON k.id = r.sketch_id
       JOIN sketch_revisions x ON x.id = k.current_revision_id
       WHERE r.id = ? AND r.archived_at IS NULL`,
    ).bind(this.roomId).first<{ sketch_id: string; owner_id: string; current_revision_id: string; content_hash: string }>();
    if (!current || (kind === "autosave" && contentHash === current.content_hash)) return;
    const revisionId = crypto.randomUUID();
    const now = new Date().toISOString();
    const editor = this.lastEditorId || current.owner_id;
    await this.env.DB.batch([
      this.env.DB.prepare(
        `INSERT INTO sketch_revisions
          (id, sketch_id, shader_frag, tweaks_json, content_hash, kind, action, trigger, created_by, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(revisionId, current.sketch_id, shader, tweaks, contentHash, kind,
          kind === "manual" ? "collaboration_snapshot" : "collaboration_snapshot",
          kind === "manual" ? null : "collaboration_periodic", editor, now),
        this.env.DB.prepare(
          kind === "manual"
           ? "UPDATE sketches SET current_revision_id = ?, saved_revision_id = ?, saved_at = ?, updated_at = ?, is_draft = 0 WHERE id = ?"
           : "UPDATE sketches SET current_revision_id = ?, updated_at = ? WHERE id = ?",
        ).bind(...(kind === "manual" ? [revisionId, revisionId, now, now, current.sketch_id] : [revisionId, now, current.sketch_id])),
      this.env.DB.prepare("UPDATE multiuser_rooms SET updated_at = ? WHERE id = ?").bind(now, this.roomId),
      ...(kind === "autosave" ? [this.env.DB.prepare(
        `DELETE FROM sketch_revisions WHERE id IN (
           SELECT id FROM sketch_revisions WHERE sketch_id = ? AND kind = 'autosave'
           ORDER BY created_at DESC LIMIT -1 OFFSET 200
         )`,
      ).bind(current.sketch_id)] : []),
    ]);
    this.dirty = false;
    this.version++;
    await this.ctx.storage.put({ dirty: false, version: this.version, lastEditorId: this.lastEditorId });
  }

  async fetch(request: Request): Promise<Response> {
    await this.ready;
    const path = new URL(request.url).pathname;
    if (request.method === "GET" && path === "/studio-ready") {
      return new Response(null, { status: this.roomId.startsWith("space~") ? 204 : 404 });
    }
    if (request.method === "POST" && path === "/studio-revalidate") {
      if (!this.roomId.startsWith("space~")) return new Response(null, { status: 404 });
      await this.roomAccess();
      return new Response(null, { status: 204 });
    }
    if (request.method === "POST" && path === "/studio-initialize") {
      const input = await request.json<{ id: string; shader: string; tweaks: object; title: string; note: string; category: string; className: string; sectionId: string | null; visibility: string; states: string[] }>();
      if (this.roomId) return new Response(null, { status: this.roomId === input.id ? 204 : 409 });
      if (!input.id.startsWith("space~")) return new Response(null, { status: 400 });
      if (input.states.length) {
        for (const state of input.states) Y.applyUpdate(this.doc, Uint8Array.from(atob(state), char => char.charCodeAt(0)), this);
      } else {
        this.doc.transact(() => {
          this.doc.getText("shader").insert(0, input.shader);
          this.doc.getMap("room").set("tweaks", JSON.stringify(input.tweaks));
          this.doc.getMap("room").set("metadata", JSON.stringify({
            title: input.title, note: input.note, category: input.category, className: input.className, sectionId: input.sectionId, visibility: input.visibility,
          }));
        }, this);
      }
      this.roomId = input.id;
      await this.ctx.storage.put({ roomId: this.roomId, ydoc: Y.encodeStateAsUpdate(this.doc).buffer });
      return new Response(null, { status: 204 });
    }
    if (request.method === "GET" && path === "/studio-state") {
      if (!this.roomId.startsWith("space~")) return new Response(null, { status: 404 });
      const bytes = Y.encodeStateAsUpdate(this.doc);
      if (bytes.length > 2_000_000) return new Response(null, { status: 413 });
      let binary = "";
      for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
      return Response.json({ shader: this.doc.getText("shader").toString(),
        tweaks: String(this.doc.getMap("room").get("tweaks") ?? "{}"), ydoc: btoa(binary), version: this.version });
    }
    if (request.method === "POST" && new URL(request.url).pathname === "/close") {
      for (const socket of this.ctx.getWebSockets()) socket.close(4404, "Room deleted");
      if (this.persistTimer) clearTimeout(this.persistTimer);
      this.persistTimer = null;
      this.dirty = false;
      await this.ctx.storage.deleteAll();
      this.doc.destroy();
      return new Response(null, { status: 204 });
    }
    if (request.method === "POST" && new URL(request.url).pathname === "/snapshot") {
      await this.snapshot(request.headers.get("x-snapshot-kind") === "manual" ? "manual" : "autosave");
      return new Response(null, { status: 204 });
    }
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("Expected WebSocket", { status: 426 });
    const roomId = request.headers.get("x-room-id") ?? "";
    const userId = request.headers.get("x-room-user-id") ?? "";
    const suppliedName = request.headers.get("x-room-user-name") ?? "";
    const name = request.headers.get("x-room-user-name-encoded") === "1" ? decodeURIComponent(suppliedName) : suppliedName;
    if (!roomId || !userId || !name) return new Response("Forbidden", { status: 403 });
    if (roomId.startsWith("space~") && roomId !== this.roomId) return new Response(null, { status: 404 });
    await this.initialize(roomId);
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    const sessionHash = request.headers.get("x-room-session");
    if (!sessionHash) return new Response("Forbidden", { status: 403 });
    const info: SocketInfo = { sessionHash, reauthorizeAt: Date.now() + 300_000, userId, name, color: colorFor(userId), clients: {} };
    server.serializeAttachment(info);
    this.ctx.acceptWebSocket(server);
    const access = await this.roomAccess();
    if (!access.has(server)) return new Response(null, { status: 101, webSocket: client });
    const sync = encoding.createEncoder();
    encoding.writeVarUint(sync, MESSAGE_SYNC);
    syncProtocol.writeSyncStep1(sync, this.doc);
    server.send(encoding.toUint8Array(sync));
    const query = encoding.createEncoder();
    encoding.writeVarUint(query, MESSAGE_QUERY_AWARENESS);
    this.sendToRoom(access, encoding.toUint8Array(query), server);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    await this.ready;
    if (!(message instanceof ArrayBuffer) || message.byteLength > 2_000_000) {
      socket.close(4400, "Invalid message");
      return;
    }
    try {
      const access = await this.roomAccess();
      if (!access.has(socket)) return;
      const decoder = decoding.createDecoder(new Uint8Array(message));
      const type = decoding.readVarUint(decoder);
      if (type === MESSAGE_SYNC) {
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, MESSAGE_SYNC);
        if (decoding.peekVarUint(decoder) !== syncProtocol.messageYjsSyncStep1 && !access.get(socket)) return;
        this.syncRecipients = access;
        try {
          syncProtocol.readSyncMessage(decoder, encoder, this.doc, socket);
        } finally {
          this.syncRecipients = null;
        }
        if (encoding.length(encoder) > 1) socket.send(encoding.toUint8Array(encoder));
        return;
      }
      if (type === MESSAGE_AWARENESS) {
        const info = socket.deserializeAttachment() as SocketInfo;
        const update = trustedAwareness(decoding.readVarUint8Array(decoder), info);
        socket.serializeAttachment(info);
        this.sendToRoom(access, awarenessMessage(update), socket);
        return;
      }
      if (type === MESSAGE_QUERY_AWARENESS) this.sendToRoom(access, new Uint8Array(message), socket);
    } catch {
      socket.close(4400, "Invalid message");
    }
  }

  async webSocketClose(socket: WebSocket, code: number, reason: string): Promise<void> {
    const info = socket.deserializeAttachment() as SocketInfo | null;
    const removed = info ? removedAwareness(info) : null;
    if (removed) this.sendToRoom(await this.roomAccess(), removed, socket);
    socket.close(code, reason);
    if (this.ctx.getWebSockets().length === 0 && this.dirty) {
      if (this.persistTimer) clearTimeout(this.persistTimer);
      this.persistTimer = null;
      await this.persist();
      await this.ctx.storage.setAlarm(Date.now() + 15_000);
    }
  }

  async webSocketError(socket: WebSocket): Promise<void> {
    socket.close(1011, "Connection error");
  }

  async alarm(): Promise<void> {
    await this.ready;
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
      await this.persist();
    }
    const dirty = await this.ctx.storage.get<boolean>("dirty");
    if (!dirty || !this.roomId || this.roomId.startsWith("space~")) return;
    const snapshotVersion = this.version;
    const shader = this.doc.getText("shader").toString();
    const tweaks = String(this.doc.getMap("room").get("tweaks") ?? "{}");
    const contentHash = await sha256(`${shader}\u0000${tweaks}`);
    const current = await this.env.DB.prepare(
      `SELECT k.id AS sketch_id, k.owner_id, k.current_revision_id, x.content_hash
       FROM multiuser_rooms r
       JOIN sketches k ON k.id = r.sketch_id
       JOIN sketch_revisions x ON x.id = k.current_revision_id
       WHERE r.id = ? AND r.archived_at IS NULL`,
    ).bind(this.roomId).first<{ sketch_id: string; owner_id: string; current_revision_id: string; content_hash: string }>();
    if (!current) return;
    if (current.content_hash !== contentHash) {
      const editor = this.lastEditorId
        ? await this.env.DB.prepare("SELECT id FROM users WHERE id = ?").bind(this.lastEditorId).first<{ id: string }>()
        : null;
      const revisionId = crypto.randomUUID();
      const now = new Date().toISOString();
      await this.env.DB.batch([
        this.env.DB.prepare(
          `INSERT INTO sketch_revisions
          (id, sketch_id, shader_frag, tweaks_json, content_hash, kind, action, trigger, created_by, created_at)
          VALUES (?, ?, ?, ?, ?, 'autosave', 'collaboration_snapshot', 'collaboration_periodic', ?, ?)`,
        ).bind(revisionId, current.sketch_id, shader, tweaks, editor?.id ?? current.owner_id, now),
        this.env.DB.prepare("UPDATE sketches SET current_revision_id = ?, updated_at = ? WHERE id = ?")
          .bind(revisionId, now, current.sketch_id),
        this.env.DB.prepare("UPDATE multiuser_rooms SET updated_at = ? WHERE id = ?").bind(now, this.roomId),
        this.env.DB.prepare(
          `DELETE FROM sketch_revisions WHERE id IN (
             SELECT id FROM sketch_revisions WHERE sketch_id = ? AND kind = 'autosave'
             ORDER BY created_at DESC LIMIT -1 OFFSET 200
           )`,
        ).bind(current.sketch_id),
      ]);
    }
    const changedAgain = this.version !== snapshotVersion;
    this.dirty = changedAgain;
    await this.ctx.storage.put("dirty", changedAgain);
    if (changedAgain) await this.ctx.storage.setAlarm(Date.now() + SNAPSHOT_INTERVAL);
  }
}

export default {
  fetch(): Response {
    return new Response("Not found", { status: 404 });
  },
};
