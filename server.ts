// Forma for bb (spike). The server is the only place that talks to Forma:
// it holds the API key (a bb secret setting), proxies Forma's MCP endpoint,
// asks the person to approve each price in the thread, and keeps the takes
// each thread made, with a cached preview, in plugin storage.
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

const takeSchema = z.object({
  jobId: z.string(),
  threadId: z.string(),
  modelId: z.string(),
  modelName: z.string(),
  prompt: z.string(),
  priceCents: z.number(),
  status: z.string(),
  createdAt: z.number(),
  approvedBy: z.enum(["person", "auto"]),
});
export type Take = z.infer<typeof takeSchema>;

const budgetSchema = z.object({
  spentCents: z.number(),
  limitCents: z.number().nullable(),
  window: z.string().nullable(),
  balanceCents: z.number(),
});
export type Budget = z.infer<typeof budgetSchema>;

export const rpcContract = defineRpcContract({
  thread_takes: {
    input: z.object({ threadId: z.string() }),
    output: z.object({
      takes: z.array(takeSchema),
      budget: budgetSchema.nullable(),
      error: z.string().nullable(),
      autoApproveUnderCents: z.number(),
    }),
  },
});

/** What the approval card shows; also the payload of the pending interaction. */
export type ApprovalPayload = {
  modelName: string;
  modelId: string;
  prompt: string;
  priceCents: number;
  budget: Budget;
};

const TAKES_CHANGED = "takes-changed";

export default async function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    apiKey: {
      type: "string",
      label: "Forma API key",
      description:
        "Create one in Forma → Account → API keys with a daily spending limit ($2/day is the default for bb).",
      secret: true,
    },
    formaUrl: {
      type: "string",
      label: "Forma address",
      default: "https://forma.cam",
    },
    autoApproveUnderCents: {
      type: "number",
      label: "Auto-approve jobs under (cents)",
      description: "0 asks every time.",
      default: 0,
    },
  });
  let config = await settings.get();
  settings.onChange((next) => {
    config = next;
  });

  // ---- Forma MCP client (stateless JSON-RPC over POST) ----
  let rpcId = 0;
  async function mcp(name: string, args: Record<string, unknown>) {
    if (!config.apiKey) throw new Error("Add a Forma API key: bb plugin config forma");
    const response = await fetch(`${config.formaUrl.replace(/\/$/, "")}/api/v1/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${config.apiKey}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: ++rpcId,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    const body = (await response.json()) as {
      result?: {
        content: { type: string; text?: string; data?: string; mimeType?: string }[];
        structuredContent?: any;
        isError?: boolean;
      };
      error?: { message: string };
    };
    if (body.error) throw new Error(body.error.message);
    const result = body.result!;
    if (result.isError)
      throw new Error(result.content.find((c) => c.type === "text")?.text ?? "Forma refused");
    return result;
  }

  async function budget(): Promise<Budget> {
    const b = (await mcp("get_balance", {})).structuredContent;
    return {
      spentCents: b.keyLimit?.spentCents ?? 0,
      limitCents: b.keyLimit?.limitCents ?? null,
      window: b.keyLimit?.window ?? null,
      balanceCents: b.availableCents,
    };
  }

  // ---- takes per thread, previews by job ----
  const takesKey = (threadId: string) => `takes:${threadId}`;
  async function takesOf(threadId: string): Promise<Take[]> {
    return (await bb.storage.kv.get<Take[]>(takesKey(threadId))) ?? [];
  }
  async function addTake(take: Take, preview?: { data: string; mimeType: string }) {
    if (preview) await bb.storage.kv.set(`preview:${take.jobId}`, preview);
    await bb.storage.kv.set(takesKey(take.threadId), [take, ...(await takesOf(take.threadId))]);
    bb.realtime.publish(TAKES_CHANGED, { threadId: take.threadId });
  }

  // The panel's <img> loads previews from here; the key never leaves the server.
  bb.http.route("GET", "/preview", async (c) => {
    const job = c.req.query("job") ?? "";
    const preview = await bb.storage.kv.get<{ data: string; mimeType: string }>(`preview:${job}`);
    if (!preview) return c.text("not found", 404);
    return new Response(Buffer.from(preview.data, "base64"), {
      headers: { "content-type": preview.mimeType, "cache-control": "private, max-age=86400" },
    });
  });

  bb.rpc.register(rpcContract, {
    thread_takes: async ({ threadId }) => {
      const takes = await takesOf(threadId);
      try {
        return { takes, budget: await budget(), error: null, autoApproveUnderCents: config.autoApproveUnderCents };
      } catch (cause) {
        return { takes, budget: null, error: String((cause as Error).message), autoApproveUnderCents: config.autoApproveUnderCents };
      }
    },
  });

  // ---- agent tools ----
  bb.agents.registerTool({
    name: "forma_models",
    description: "List Forma's image, video and audio models with a typical price.",
    presentation: { label: { pending: "Listing Forma models", completed: "Listed Forma models" } },
    parameters: z.object({ kind: z.enum(["image", "video", "audio"]).optional() }),
    async execute({ kind }) {
      const result = await mcp("list_models", kind ? { kind } : {});
      return result.content.find((c) => c.type === "text")?.text ?? "";
    },
  });

  bb.agents.registerTool({
    name: "forma_generate",
    description:
      "Generate an image (or video) with Forma. Forma quotes the exact price, the person approves it in the thread, then the job runs. Returns the result preview and its asset id.",
    instructions:
      "Use forma_generate for images and video the project needs. Every paid job is approved by the person; never retry a declined job. After it completes, show the result with the directive ::forma-take{job=\"<jobId>\"} on its own line.",
    presentation: { label: { pending: "Generating with Forma", completed: "Generated with Forma" } },
    parameters: z.object({
      modelId: z.string().describe("A model id from forma_models"),
      prompt: z.string().min(1).max(4000),
      workflow: z.string().default("text-to-image"),
      inputs: z.record(z.string(), z.unknown()).optional(),
    }),
    async execute({ modelId, prompt, workflow, inputs }, { threadId, signal }) {
      const model = (await mcp("get_model", { modelId })).structuredContent;
      const quote = (await mcp("quote", { modelId, workflow, prompt, ...(inputs ? { inputs } : {}) }))
        .structuredContent as { quoteId: string; priceCents: number; price: string };
      const current = await budget();
      let approvedBy: Take["approvedBy"] = "auto";
      if (quote.priceCents >= config.autoApproveUnderCents) {
        const payload: ApprovalPayload = {
          modelName: model.name,
          modelId,
          prompt,
          priceCents: quote.priceCents,
          budget: current,
        };
        const answer = await bb.ui.requestInput(
          {
            threadId,
            rendererId: "approve-price",
            title: `${model.name} · ${quote.price}`,
            payload,
            presentation: {
              label: { pending: `Waiting for approval of ${quote.price}`, completed: `Approved ${quote.price}` },
            },
            describeSubmission: (value) => ({
              title: (value as { approved?: boolean }).approved ? `Approved ${quote.price} for ${model.name}` : "Declined",
            }),
          },
          { signal },
        );
        if (answer.outcome !== "submitted" || !(answer.value as { approved?: boolean }).approved)
          return { content: [{ type: "text", text: "The person declined this job. Nothing was charged. Do not retry it." }], isError: true };
        approvedBy = "person";
      }
      // maxCostCents = the approved price: Forma refuses anything above it.
      const job = await mcp("generate", { quoteId: quote.quoteId, maxCostCents: quote.priceCents });
      const s = job.structuredContent as { jobId: string; status: string; priceCents: number; price: string; asset: string };
      const image = job.content.find((c) => c.type === "image");
      await addTake(
        {
          jobId: s.jobId,
          threadId,
          modelId,
          modelName: model.name,
          prompt,
          priceCents: s.priceCents,
          status: s.status,
          createdAt: Date.now(),
          approvedBy,
        },
        image?.data ? { data: image.data, mimeType: image.mimeType! } : undefined,
      );
      return {
        content: [
          { type: "text", text: JSON.stringify({ jobId: s.jobId, status: s.status, price: s.price, asset: s.asset }) },
          ...(image?.data ? [{ type: "image" as const, data: image.data, mimeType: image.mimeType! }] : []),
        ],
      };
    },
  });

  // ---- @forma mentions: attach an earlier creation as a reference ----
  bb.ui.registerMentionProvider({
    id: "creations",
    label: "Forma creations",
    async search({ query }) {
      const jobs = (await mcp("list_jobs", { status: "COMPLETED", limit: 20 })).structuredContent.jobs as {
        jobId: string;
        modelId: string;
        prompt?: string;
        price?: string;
      }[];
      return jobs
        .filter((j) => !query || (j.prompt ?? "").toLowerCase().includes(query.toLowerCase()))
        .slice(0, 8)
        .map((j) => ({ id: j.jobId, title: (j.prompt ?? j.modelId).slice(0, 60), subtitle: `${j.modelId} · ${j.price ?? ""}` }));
    },
    async resolve(jobId) {
      return { context: `Forma creation asset:${jobId}. Pass it as a reference input to forma_generate.` };
    },
  });
}
