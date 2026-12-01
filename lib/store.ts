// Takes and cached media, in the plugin's own SQLite (kv is capped at 256 KB,
// a video is not).
import type { BbPluginApi } from "@get-bb/plugin-sdk";

export type TakeStatus = "pending" | "running" | "completed" | "failed" | "unknown";
export type Kind = "image" | "video" | "audio";

export type StoredTake = {
  jobId: string;
  threadId: string;
  modelId: string;
  modelName: string;
  prompt: string;
  workflow: string;
  kind: Kind;
  priceCents: number;
  status: TakeStatus;
  createdAt: number;
  approvedBy: "person" | "auto";
  savedPath: string | null;
  error: string | null;
};

export type Variant = "preview" | "file";
export const MAX_FILE_BYTES = 50 * 1024 * 1024;

const MIGRATIONS = [
  `CREATE TABLE takes (
    job_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, model_id TEXT NOT NULL, model_name TEXT NOT NULL,
    prompt TEXT NOT NULL, workflow TEXT NOT NULL, kind TEXT NOT NULL, price_cents INTEGER NOT NULL,
    status TEXT NOT NULL, created_at INTEGER NOT NULL, approved_by TEXT NOT NULL,
    saved_path TEXT, error TEXT)`,
  `CREATE INDEX takes_by_thread ON takes (thread_id, created_at DESC)`,
  `CREATE TABLE media (job_id TEXT NOT NULL, variant TEXT NOT NULL, mime TEXT NOT NULL, data BLOB NOT NULL,
    PRIMARY KEY (job_id, variant))`,
];

type Row = Record<string, any>;
const toTake = (r: Row): StoredTake => ({
  jobId: r.job_id,
  threadId: r.thread_id,
  modelId: r.model_id,
  modelName: r.model_name,
  prompt: r.prompt,
  workflow: r.workflow,
  kind: r.kind,
  priceCents: r.price_cents,
  status: r.status,
  createdAt: r.created_at,
  approvedBy: r.approved_by,
  savedPath: r.saved_path,
  error: r.error,
});

export function createStore(bb: BbPluginApi) {
  const db = bb.storage.database();
  bb.storage.migrate(db, MIGRATIONS);

  return {
    /** Insert, or update status/price/error of a take already stored for this job. */
    upsertTake(t: StoredTake) {
      db.prepare(
        `INSERT INTO takes (job_id, thread_id, model_id, model_name, prompt, workflow, kind, price_cents, status, created_at, approved_by, saved_path, error)
         VALUES (@jobId, @threadId, @modelId, @modelName, @prompt, @workflow, @kind, @priceCents, @status, @createdAt, @approvedBy, @savedPath, @error)
         ON CONFLICT(job_id) DO UPDATE SET status=excluded.status, price_cents=excluded.price_cents, error=excluded.error`,
      ).run(t);
    },
    getTake(jobId: string): StoredTake | null {
      const r = db.prepare("SELECT * FROM takes WHERE job_id=?").get(jobId) as Row | undefined;
      return r ? toTake(r) : null;
    },
    /** Newest first. */
    takesOf(threadId: string): StoredTake[] {
      return (db.prepare("SELECT * FROM takes WHERE thread_id=? ORDER BY created_at DESC, rowid DESC").all(threadId) as Row[]).map(toTake);
    },
    setSavedPath(jobId: string, path: string) {
      db.prepare("UPDATE takes SET saved_path=? WHERE job_id=?").run(path, jobId);
    },
    putMedia(jobId: string, variant: Variant, mime: string, bytes: Buffer) {
      if (bytes.length > MAX_FILE_BYTES) return false;
      db.prepare("INSERT OR REPLACE INTO media (job_id, variant, mime, data) VALUES (?,?,?,?)").run(jobId, variant, mime, bytes);
      return true;
    },
    getMedia(jobId: string, variant: Variant): { mime: string; data: Buffer } | null {
      const r = db.prepare("SELECT mime, data FROM media WHERE job_id=? AND variant=?").get(jobId, variant) as Row | undefined;
      return r ? { mime: r.mime, data: r.data } : null;
    },
    hasMedia(jobId: string, variant: Variant) {
      return !!db.prepare("SELECT 1 FROM media WHERE job_id=? AND variant=?").get(jobId, variant);
    },
  };
}
export type Store = ReturnType<typeof createStore>;
