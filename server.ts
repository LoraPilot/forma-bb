// Forma for bb. The server is the only place that talks to Forma: it holds the
// API key (a bb secret setting, never sent to the frontend or logged), checks
// the price and the key's daily limit before it ever asks, asks the person to
// approve the exact price in the thread, runs the job with that price as the
// cap, and keeps the takes and their media in the plugin's SQLite.
import { posix } from "node:path";
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  FormaError,
  NO_LIMIT_MESSAGE,
  checkAffordable,
  createFormaClient,
  getBalance,
  normalizeFormaUrl,
  refusalText,
  usd,
  type BalanceView,
  type Fetch,
  type McpResult,
} from "./lib/forma.ts";
import { MAX_FILE_BYTES, createStore, type Kind, type StoredTake, type TakeStatus } from "./lib/store.ts";

// ---------------------------------------------------------------------------
// The contract the UI uses. Keep these exports: app.tsx imports them.
// ---------------------------------------------------------------------------

const takeSchema = z.object({
  jobId: z.string(),
  threadId: z.string(),
  modelId: z.string(),
  modelName: z.string(),
  prompt: z.string(),
  workflow: z.string(),
  kind: z.enum(["image", "video", "audio"]),
  priceCents: z.number(),
  /** pending/running while Forma works; "unknown" = Forma couldn't confirm, balance stays reserved. */
  status: z.enum(["pending", "running", "completed", "failed", "unknown"]),
  createdAt: z.number(),
  approvedBy: z.enum(["person", "auto"]),
  /** Path relative to the thread's checkout once saved with forma_save / save_take. */
  savedPath: z.string().nullable(),
  /** Plain reason for failed / unknown takes. */
  error: z.string().nullable(),
});
export type Take = z.infer<typeof takeSchema>;

/** The key's limit window and the account balance. limitCents is null only if the key has no limit (the plugin refuses such keys). */
const budgetSchema = z.object({
  spentCents: z.number(),
  limitCents: z.number().nullable(),
  leftCents: z.number().nullable(),
  window: z.string().nullable(),
  balanceCents: z.number(),
});
export type Budget = z.infer<typeof budgetSchema>;

const statusSchema = z.object({
  configured: z.boolean(),
  keyOk: z.boolean(),
  error: z.string().nullable(),
  budget: budgetSchema.nullable(),
  autoApproveUnderCents: z.number(),
  formaUrl: z.string(),
});
export type Status = z.infer<typeof statusSchema>;

const mutation = z.object({ ok: z.boolean(), error: z.string().nullable() });

export const rpcContract = defineRpcContract({
  thread_takes: {
    input: z.object({ threadId: z.string() }),
    output: z.object({
      takes: z.array(takeSchema), // newest first
      budget: budgetSchema.nullable(),
      error: z.string().nullable(),
      autoApproveUnderCents: z.number(),
    }),
  },
  status: { input: z.object({}), output: statusSchema },
  /** Validates the key against Forma before saving; refuses 401s and keys without a limit. */
  set_key: {
    input: z.object({ apiKey: z.string().min(1) }),
    output: mutation.extend({ budget: budgetSchema.nullable() }),
  },
  /** 0..key limit, at most 100 (= $1). */
  set_auto_approve: { input: z.object({ cents: z.number().int() }), output: mutation.extend({ autoApproveUnderCents: z.number() }) },
  /** Writes the take's full file into the thread's checkout; `path` is relative to it. */
  save_take: {
    input: z.object({ jobId: z.string(), threadId: z.string(), path: z.string().optional(), overwrite: z.boolean().optional() }),
    output: mutation.extend({ savedPath: z.string().nullable() }),
  },
});

/**
 * What the approval card shows; also the payload of the pending interaction
 * (rendererId "approve-price"). The submitted value is `{ approved: boolean }`.
 */
export type ApprovalPayload = {
  modelName: string;
  modelId: string;
  workflow: string;
  kind: Kind;
  prompt: string;
  priceCents: number;
  /** The budget now, before this job. */
  budget: Budget;
  /** What the budget will read if approved. */
  after: { spentCents: number; leftCents: number | null; balanceCents: number };
};

/** Realtime channel: published on every change to takes, key, budget or settings. Payload `{ threadId: string | null }`. */
export const TAKES_CHANGED = "takes-changed";

/** HTTP route for the UI's <img>/<video>: /api/v1/plugins/<id>/http/media?job=<jobId>&variant=preview|file */
export const MEDIA_ROUTE = "/media";

// ---------------------------------------------------------------------------

export type PluginOptions = {
  fetch?: Fetch;
  /** How often a still-running job is checked. Default 5 s. */
  pollMs?: number;
  /** How long to wait for a job before handing back "still running". Default 15 min. */
  maxWaitMs?: number;
};

const toBudget = (b: BalanceView): Budget => ({
  spentCents: b.spentCents,
  limitCents: b.limitCents,
  leftCents: b.leftCents,
  window: b.window,
  balanceCents: b.availableCents,
});

const failedStatuses = new Set(["FAILED", "CANCELLED", "TIMED_OUT"]);
const takeStatusOf = (s: string): TakeStatus =>
  s === "COMPLETED" ? "completed" : failedStatuses.has(s) ? "failed" : s === "UNKNOWN" ? "unknown" : s === "IN_QUEUE" || s === "SUBMITTING" ? "pending" : "running";

const EXT: Record<string, string> = {
  "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif",
  "video/mp4": "mp4", "video/webm": "webm", "audio/mpeg": "mp3", "audio/wav": "wav", "audio/ogg": "ogg",
};
const DEFAULT_EXT: Record<Kind, string> = { image: "png", video: "mp4", audio: "mp3" };

const slug = (prompt: string) =>
  prompt.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "") || "take";

/** A path inside the checkout: relative, normalized, no `..`, no NUL. Returns it or throws a plain message. */
export function safeRelativePath(input: string): string {
  if (!input || input.includes("\0")) throw new Error("That path is not valid.");
  if (input.includes("\\") || input.startsWith("/") || /^[a-zA-Z]:/.test(input))
    throw new Error("Give a path inside the project, like assets/forma/hero.png.");
  const normalized = posix.normalize(input);
  if (normalized === "." || normalized === ".." || normalized.startsWith("../") || normalized.endsWith("/"))
    throw new Error("The path must be a file inside the project.");
  return normalized;
}

const text = (t: string, isError = false) => ({ content: [{ type: "text" as const, text: t }], ...(isError ? { isError: true } : {}) });

export function createPlugin(options: PluginOptions = {}) {
  const fetchImpl: Fetch = options.fetch ?? ((...a) => globalThis.fetch(...a));
  const pollMs = options.pollMs ?? 5000;
  const maxWaitMs = options.maxWaitMs ?? 15 * 60_000;

  return async function plugin(bb: BbPluginApi) {
    const settings = bb.settings.define({
      apiKey: {
        type: "string",
        label: "Forma API key",
        description: "Added in the Forma tab. Create one with a daily limit in Forma → Account → API keys.",
        secret: true,
      },
      formaUrl: { type: "string", label: "Forma address", default: "https://forma.cam" },
      autoApproveUnderCents: {
        type: "number",
        label: "Auto-approve jobs under (cents)",
        description: "0 asks every time. At most 100 and never above the key's limit.",
        default: 0,
      },
    });
    let config = await settings.get();
    settings.onChange((next) => {
      config = next;
    });
    if (!config.apiKey) bb.status.needsConfiguration("Add your Forma key in the Forma tab.");

    const forma = createFormaClient(fetchImpl, () => ({ apiKey: config.apiKey ?? "", formaUrl: config.formaUrl }));
    const store = createStore(bb);
    const changed = (threadId: string | null) => bb.realtime.publish(TAKES_CHANGED, { threadId });
    const sleep = (ms: number, signal: AbortSignal) =>
      new Promise<void>((resolve) => {
        const t = setTimeout(resolve, ms);
        signal.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
      });

    // ---- media: plain GET, never with the key (links are pre-signed, on another host) ----
    async function download(url: string): Promise<{ bytes: Buffer; mime: string } | null> {
      try {
        const res = await fetchImpl(url);
        if (!res.ok) return null;
        const declared = Number(res.headers.get("content-length") ?? 0);
        if (declared > MAX_FILE_BYTES) return null;
        const bytes = Buffer.from(await res.arrayBuffer());
        if (bytes.length > MAX_FILE_BYTES) return null;
        return { bytes, mime: (res.headers.get("content-type") ?? "application/octet-stream").split(";")[0]!.trim() };
      } catch {
        return null;
      }
    }

    bb.http.route("GET", MEDIA_ROUTE, async (c) => {
      const variant = c.req.query("variant") === "file" ? "file" : "preview";
      const media = store.getMedia(c.req.query("job") ?? "", variant);
      if (!media) return c.text("not found", 404);
      return new Response(new Uint8Array(media.data), {
        headers: { "content-type": media.mime, "cache-control": "private, max-age=86400" },
      });
    });

    // ---- budget / status ----
    const balance = () => getBalance(forma);
    const errorText = (e: unknown) =>
      e instanceof FormaError ? refusalText(e) : "Couldn't read Forma just now.";

    async function currentStatus(): Promise<Status> {
      const base = { configured: !!config.apiKey, autoApproveUnderCents: config.autoApproveUnderCents, formaUrl: config.formaUrl };
      if (!config.apiKey) return { ...base, keyOk: false, error: null, budget: null };
      try {
        const b = await balance();
        if (b.limitCents == null) return { ...base, keyOk: false, error: NO_LIMIT_MESSAGE, budget: toBudget(b) };
        return { ...base, keyOk: true, error: null, budget: toBudget(b) };
      } catch (e) {
        return { ...base, keyOk: false, error: errorText(e), budget: null };
      }
    }

    // ---- applying a Forma job to its take ----
    /** Update the take from a get_job/generate result; at completion cache the preview and (non-image) the file. */
    async function applyJob(take: StoredTake, res: McpResult): Promise<StoredTake> {
      const s = res.structured;
      const status = takeStatusOf(s.status);
      const next: StoredTake = {
        ...take,
        status,
        priceCents: s.priceCents ?? take.priceCents,
        error: status === "failed" ? (s.error ?? "Forma couldn't finish this job.") : status === "unknown" ? take.error : null,
      };
      if (status === "completed") {
        if (res.preview) store.putMedia(take.jobId, "preview", res.preview.mimeType, Buffer.from(res.preview.data, "base64"));
        if (take.kind !== "image" && s.url && !store.hasMedia(take.jobId, "file")) {
          const file = await download(s.url);
          if (file) store.putMedia(take.jobId, "file", file.mime, file.bytes);
        }
      }
      store.upsertTake(next);
      changed(take.threadId);
      return next;
    }

    // ---- RPCs ----
    bb.rpc.register(rpcContract, {
      status: async () => currentStatus(),

      thread_takes: async ({ threadId }) => {
        const takes = store.takesOf(threadId);
        const s = await currentStatus();
        return { takes, budget: s.budget, error: s.configured ? s.error : null, autoApproveUnderCents: config.autoApproveUnderCents };
      },

      // The address is only a CLI setting (`bb plugin config forma set formaUrl …`), never an RPC input,
      // so nothing in the UI can send a key elsewhere.
      set_key: async ({ apiKey }) => {
        try {
          const url = normalizeFormaUrl(config.formaUrl);
          const b = await getBalance(forma, { apiKey: apiKey.trim(), formaUrl: url });
          if (b.limitCents == null) return { ok: false, error: NO_LIMIT_MESSAGE, budget: null };
          config = await settings.experimental_set({ apiKey: apiKey.trim(), formaUrl: url });
          // keep the stored auto-approve inside the new key's limit
          if (config.autoApproveUnderCents > Math.min(100, b.limitCents))
            config = await settings.experimental_set({ autoApproveUnderCents: Math.min(100, b.limitCents) });
          changed(null);
          return { ok: true, error: null, budget: toBudget(b) };
        } catch (e) {
          return { ok: false, error: errorText(e), budget: null };
        }
      },

      set_auto_approve: async ({ cents }) => {
        let cap = 100;
        try {
          const b = await balance();
          if (b.limitCents != null) cap = Math.min(cap, b.limitCents);
        } catch {
          // no key or unreachable: the $1 ceiling still applies
        }
        if (cents < 0 || cents > cap)
          return { ok: false, error: `Choose between $0.00 and ${usd(cap)}.`, autoApproveUnderCents: config.autoApproveUnderCents };
        config = await settings.experimental_set({ autoApproveUnderCents: cents });
        changed(null);
        return { ok: true, error: null, autoApproveUnderCents: cents };
      },

      save_take: async ({ jobId, threadId, path, overwrite }) => {
        try {
          return { ok: true, error: null, savedPath: await saveTake({ jobId, threadId, path, overwrite }) };
        } catch (e) {
          return { ok: false, error: e instanceof FormaError ? refusalText(e) : (e as Error).message, savedPath: null };
        }
      },
    });

    // ---- save into the checkout ----
    async function saveTake(a: { jobId: string; threadId: string; path?: string; overwrite?: boolean }): Promise<string> {
      const take = store.getTake(a.jobId);
      if (!take) throw new Error("Forma job not found in this plugin. Make it with forma_generate first.");
      if (take.threadId !== a.threadId) throw new Error("That take belongs to another thread.");
      if (a.path != null) safeRelativePath(a.path); // fail before any network
      const thread = (await bb.sdk.threads.get({ threadId: a.threadId, include: "environment" })) as unknown as {
        environment?: { path: string | null; hostId: string | null } | null;
      };
      const environment = thread.environment;
      const root = environment?.path;
      if (!root) throw new Error("This thread has no project checkout to save into.");

      // fresh 5-minute link, then a plain download (no key)
      let file = store.getMedia(a.jobId, "file");
      let bytes = file?.data;
      let mime = file?.mime;
      if (!bytes) {
        const res = await forma.call("get_job", { jobId: a.jobId });
        const updated = await applyJob(take, res);
        if (updated.status !== "completed" || !res.structured.url)
          throw new Error("This job isn't finished, so there is no file to save yet.");
        const got = await download(res.structured.url);
        if (!got) throw new Error("Couldn't download the file from Forma (or it is larger than 50 MB).");
        bytes = got.bytes;
        mime = got.mime;
      }
      const ext = EXT[mime ?? ""] ?? DEFAULT_EXT[take.kind];
      const rel = safeRelativePath(a.path ?? `assets/forma/${slug(take.prompt)}-${take.jobId.slice(0, 8)}.${ext}`);
      const written = await bb.sdk.files.write({
        ...(environment?.hostId ? { hostId: environment.hostId } : {}),
        path: posix.join(root, rel),
        rootPath: root,
        content: Buffer.from(bytes).toString("base64"),
        contentEncoding: "base64",
        createParents: true,
        ...(a.overwrite ? {} : { expectedSha256: null }), // create-only unless asked
      });
      if (written.outcome === "conflict") throw new Error(`${rel} already exists. Pick another path or save with overwrite.`);
      store.setSavedPath(a.jobId, rel);
      changed(take.threadId);
      return rel;
    }

    // ---- agent tools ----
    bb.agents.registerTool({
      name: "forma_models",
      description: "List Forma's image, video and audio models with a typical price.",
      presentation: { label: { pending: "Listing Forma models", completed: "Listed Forma models" } },
      parameters: z.object({ kind: z.enum(["image", "video", "audio"]).optional() }),
      async execute({ kind }) {
        if (!config.apiKey) return text("Add your Forma key in the Forma tab.", true);
        try {
          const r = await forma.call("list_models", kind ? { kind } : {});
          return text(JSON.stringify(r.structured));
        } catch (e) {
          return text(errorText(e), true);
        }
      },
    });

    bb.agents.registerTool({
      name: "forma_generate",
      description:
        "Generate an image, video or audio clip with Forma. Forma quotes the exact price, the person approves it in the thread, then the job runs. Returns the job id, a preview for images, and the line that shows the result.",
      instructions: [
        "Use forma_generate for images and video the project needs; see the forma skill.",
        "Every paid job is approved by the person in the thread. If the tool answers that it is waiting for approval, end your turn without writing any text.",
        "When the result arrives, reply with just its `::forma-take{job=\"…\"}` line on its own line and at most one sentence.",
        "Never retry a declined job, a reached limit or an unknown outcome.",
      ].join("\n"),
      presentation: { label: { pending: "Generating with Forma", completed: "Generated with Forma" } },
      parameters: z.object({
        modelId: z.string().describe("A model id from forma_models"),
        prompt: z.string().min(1).max(4000),
        workflow: z.string().optional().describe("Required when the model supports multiple workflows"),
        inputs: z.record(z.string(), z.unknown()).optional(),
      }),
      async execute({ modelId, prompt, workflow, inputs }, { threadId, signal }) {
        if (!config.apiKey) return text("Add your Forma key in the Forma tab.", true);
        let price = 0;
        let bal: BalanceView | undefined;
        let take: StoredTake | undefined;
        let approvedBy: Take["approvedBy"] = "auto";
        let submitted = false;
        try {
          const model = (await forma.call("get_model", { modelId }, undefined, signal)).structured;
          if (workflow === undefined) {
            const workflows: string[] = model.workflows;
            if (!workflows.length) return text("This model has no available workflows.", true);
            if (workflows.length > 1) return text(`Choose a workflow for ${model.name}: ${workflows.join(", ")}.`, true);
            workflow = workflows[0]!;
          }
          const quoteArgs = { modelId, workflow, prompt, ...(inputs ? { inputs } : {}) };
          let requestId: string | undefined;
          let res: McpResult;
          for (;;) {
            const quote = (await forma.call("quote", { ...quoteArgs, ...(requestId ? { requestId } : {}) }, undefined, signal)).structured as {
              quoteId: string;
              requestId: string;
              expires: string;
              priceCents: number;
              price: string;
            };
            price = quote.priceCents;
            bal = await balance();
            const refusal = checkAffordable(bal, price);
            if (refusal) return text(refusal.text, true); // no card: it could never be approved

            // The cap is applied here, where money is spent: the stored setting can be edited by hand.
            const autoUnder = Math.min(config.autoApproveUnderCents, 100, bal.limitCents ?? 0);
            if (!requestId && price < autoUnder) {
              approvedBy = "auto";
            } else {
              const payload: ApprovalPayload = {
                modelName: model.name,
                modelId,
                workflow,
                kind: model.kind,
                prompt,
                priceCents: price,
                budget: toBudget(bal),
                after: {
                  spentCents: bal.spentCents + price,
                  leftCents: (bal.leftCents ?? 0) - price,
                  balanceCents: bal.availableCents - price,
                },
              };
              const answer = await bb.ui.requestInput(
                {
                  threadId,
                  rendererId: "approve-price",
                  title: `${model.name} · ${quote.price}`,
                  payload,
                  presentation: { label: { pending: `Waiting for approval of ${quote.price}`, completed: `Approved ${quote.price}` } },
                  describeSubmission: (value) => ({
                    title: (value as { approved?: boolean })?.approved ? `Approved ${quote.price} for ${model.name}` : "Declined",
                  }),
                },
                { signal },
              );
              if (answer.outcome !== "submitted" || !(answer.value as { approved?: boolean } | null)?.approved)
                return text("Declined. Nothing was charged. Don't retry unless the person asks.", true);
              approvedBy = "person";
            }

            // The cap is exactly the approved price: Forma refuses anything above it.
            try {
              if (Date.parse(quote.expires) <= Date.now())
                throw new FormaError("QUOTE_EXPIRED", "The quote expired.");
              submitted = true;
              res = await forma.call("generate", { quoteId: quote.quoteId, maxCostCents: price }, undefined, signal);
              break;
            } catch (e) {
              if (e instanceof FormaError && e.code === "QUOTE_EXPIRED") {
                submitted = false;
                if (requestId) return text("The refreshed quote expired. Nothing was charged. (QUOTE_EXPIRED)", true);
                requestId = quote.requestId;
                continue;
              }
              if (e instanceof FormaError && e.code === "UNKNOWN_OUTCOME" && typeof e.extra.jobId === "string") {
                const stuck: StoredTake = {
                  jobId: e.extra.jobId, threadId, modelId, modelName: model.name, prompt, workflow, kind: model.kind,
                  priceCents: price, status: "unknown", createdAt: Date.now(), approvedBy, savedPath: null,
                  error: refusalText(e),
                };
                store.upsertTake(stuck);
                changed(threadId);
              }
              throw e;
            }
          }
          take = {
            jobId: res.structured.jobId, threadId, modelId, modelName: model.name, prompt, workflow, kind: model.kind,
            priceCents: res.structured.priceCents ?? price, status: "running", createdAt: Date.now(), approvedBy,
            savedPath: null, error: null,
          };
          store.upsertTake(take);
          take = await applyJob(take, res);

          // generate waits about a minute; video usually needs longer
          const deadline = Date.now() + maxWaitMs;
          while ((take.status === "pending" || take.status === "running") && Date.now() < deadline && !signal.aborted) {
            await sleep(pollMs, signal);
            if (signal.aborted) break;
            res = await forma.call("get_job", { jobId: take.jobId }, undefined, signal);
            take = await applyJob(take, res);
          }
          return describe(take, res, signal.aborted);
        } catch (e) {
          if (!(e instanceof FormaError)) {
            if (signal.aborted) return text(take ? `Stopped waiting. The job keeps running in Forma; check it later with forma_job ${take.jobId}.` : submitted ? "Stopped while the job was being sent; it may be running in Forma. Don't retry." : "Stopped before anything was charged.", true);
            throw e;
          }
          // A transport failure after submitting may still have started the job: never invite a retry.
          // RATE_LIMITED answers before any tool runs, so it alone is safe to retry.
          if (submitted && !take && e.retryable && e.code !== "RATE_LIMITED")
            return text(`Forma didn't answer after the job was sent, so it may be running. Don't retry; check the Forma tab or ask the person to look in Forma. (${e.code})`, true);
          return text(refusalText(e, { balance: bal, priceCents: price }), true);
        }
      },
    });

    function describe(take: StoredTake, res: McpResult, stopped: boolean) {
      const line = `::forma-take{job="${take.jobId}"}`;
      const summary = JSON.stringify({ jobId: take.jobId, status: take.status, price: usd(take.priceCents), asset: res.structured.asset ?? null });
      switch (take.status) {
        case "completed":
          return {
            content: [
              { type: "text" as const, text: `${summary}\nDone. Reply with exactly this line, then at most one sentence:\n${line}` },
              ...(res.preview ? [{ type: "image" as const, data: res.preview.data, mimeType: res.preview.mimeType }] : []),
            ],
          };
        case "failed":
          return text(`The job failed: ${take.error} Nothing was charged. Job ${take.jobId}. Don't retry unless the person asks.`, true);
        case "unknown":
          return text(`Forma couldn't confirm the job; your balance stays reserved; don't retry; contact Forma support with job ${take.jobId}. (UNKNOWN_OUTCOME)`, true);
        default:
          return text(
            `${summary}\n${stopped ? "Stopped waiting" : "Still running after 15 minutes"}. The job continues in Forma and was approved at ${usd(take.priceCents)}. Check it later with forma_job ${take.jobId}. Don't start another. Show it with:\n${line}`,
          );
      }
    }

    bb.agents.registerTool({
      name: "forma_job",
      description: "Check a Forma job by id (status, price, a fresh file link) and update its card. Use it for a job that was still running.",
      presentation: { label: { pending: "Checking Forma job", completed: "Checked Forma job" } },
      parameters: z.object({ jobId: z.string() }),
      async execute({ jobId }, { threadId }) {
        if (!config.apiKey) return text("Add your Forma key in the Forma tab.", true);
        const take = store.getTake(jobId);
        if (!take || take.threadId !== threadId) return text("That job wasn't made in this thread.", true);
        try {
          const res = await forma.call("get_job", { jobId });
          const updated = take ? await applyJob(take, res) : null;
          const line = updated ? `\n::forma-take{job="${jobId}"}` : "";
          return {
            content: [
              { type: "text" as const, text: JSON.stringify(res.structured) + line },
              ...(res.preview ? [{ type: "image" as const, data: res.preview.data, mimeType: res.preview.mimeType }] : []),
            ],
          };
        } catch (e) {
          return text(errorText(e), true);
        }
      },
    });

    bb.agents.registerTool({
      name: "forma_save",
      description:
        "Save a finished Forma take into the project (the thread's checkout). Default path assets/forma/<prompt>-<job>.<ext>; a given path must be relative and inside the project. Won't overwrite unless overwrite is true. Returns the saved path.",
      presentation: { label: { pending: "Saving Forma file", completed: "Saved Forma file" } },
      parameters: z.object({ jobId: z.string(), path: z.string().optional(), overwrite: z.boolean().optional() }),
      async execute({ jobId, path, overwrite }, { threadId }) {
        if (!config.apiKey) return text("Add your Forma key in the Forma tab.", true);
        try {
          const saved = await saveTake({ jobId, threadId, path, overwrite });
          return text(`Saved to ${saved}`);
        } catch (e) {
          return text(e instanceof FormaError ? refusalText(e) : (e as Error).message, true);
        }
      },
    });

    // ---- @ mentions: attach an earlier creation as a reference ----
    bb.ui.registerMentionProvider({
      id: "creations",
      label: "Forma creations",
      async search({ query }) {
        if (!config.apiKey) return [];
        const jobs = (await forma.call("list_jobs", { status: "COMPLETED", limit: 20 })).structured.jobs as {
          jobId: string;
          modelId: string | null;
          prompt?: string;
          price?: string;
        }[];
        return jobs
          .filter((j) => !query || (j.prompt ?? "").toLowerCase().includes(query.toLowerCase()))
          .slice(0, 8)
          .map((j) => ({
            id: j.jobId,
            title: (j.prompt ?? j.modelId ?? "Forma creation").slice(0, 60),
            subtitle: [j.modelId, j.price].filter(Boolean).join(" · "),
          }));
      },
      async resolve(jobId) {
        return { context: `Forma creation asset:${jobId}. Pass "asset:${jobId}" as a reference input to forma_generate.` };
      },
    });
  };
}

export default createPlugin();
