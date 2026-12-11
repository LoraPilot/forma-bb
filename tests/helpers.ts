import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { createPlugin, type PluginOptions } from "../server.ts";

export const KEY = "forma_secret_key_123";
export const JOB = "11111111-2222-3333-4444-555555555555";
export const PNG = Buffer.from("fake-png-bytes").toString("base64");

type ToolResult = { structuredContent?: any; content?: any[]; isError?: boolean };
type Handler = (args: any) => ToolResult | Promise<ToolResult>;

export const ok = (value: any, extra: any[] = []): ToolResult => ({
  structuredContent: value,
  content: [{ type: "text", text: JSON.stringify(value) }, ...extra],
});
export const refuse = (code: string, message = code, extra = {}): ToolResult => ({
  isError: true,
  content: [{ type: "text", text: message }],
  structuredContent: { code, message, retryable: false, next: "", ...extra },
});
export const balance = (o: { limit?: number | null; spent?: number; available?: number } = {}) => {
  const limit = o.limit === undefined ? 200 : o.limit;
  const spent = o.spent ?? 0;
  return ok({
    availableCents: o.available ?? 5000,
    keyLimit: limit === null ? null : { limitCents: limit, window: "24 hours", spentCents: spent, leftCents: Math.max(0, limit - spent) },
  });
};

/** A fake Forma: tool handlers by name, plus every request recorded. */
export function fakeForma(tools: Record<string, Handler>, media: Record<string, () => Response> = {}) {
  const calls: { tool: string; args: any; auth: string | null }[] = [];
  const mediaRequests: { url: string; headers: Headers }[] = [];
  const fetch = (async (input: any, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/api/v1/mcp")) {
      const headers = new Headers(init?.headers);
      const { params } = JSON.parse(String(init?.body));
      if (headers.get("authorization") === "Bearer bad-key") return new Response("no", { status: 401 });
      calls.push({ tool: params.name, args: params.arguments, auth: headers.get("authorization") });
      const handler = tools[params.name];
      if (!handler) return Response.json({ jsonrpc: "2.0", id: 1, result: refuse("INTERNAL", `no mock for ${params.name}`) });
      return Response.json({ jsonrpc: "2.0", id: 1, result: await handler(params.arguments) });
    }
    mediaRequests.push({ url, headers: new Headers(init?.headers) });
    const m = media[url];
    return m ? m() : new Response("missing", { status: 404 });
  }) as typeof globalThis.fetch;
  return { fetch, calls, mediaRequests, callsTo: (t: string) => calls.filter((c) => c.tool === t) };
}

export const model = (o: any = {}) => ok({ id: "seedream", name: "Seedream 4.0", kind: "image", workflows: ["text-to-image"], inputs: [], ...o });
export const quote = (cents: number, quoteId = "q-1", expires = new Date(Date.now() + 600_000).toISOString()) => ok({ quoteId, requestId: "r-1", priceCents: cents, price: `$${(cents / 100).toFixed(2)}`, expires });
export const image = () => ({ type: "image", data: PNG, mimeType: "image/jpeg" });
export const completed = (cents: number, extra: any = {}, content: any[] = [image()]) =>
  ok({ jobId: JOB, status: "COMPLETED", priceCents: cents, price: `$${(cents / 100).toFixed(2)}`, asset: `asset:${JOB}`, url: "https://media.example/file", ...extra }, content);

export async function setup(
  tools: Record<string, Handler>,
  opts: { settings?: Record<string, any>; plugin?: PluginOptions; sdk?: any; media?: Record<string, () => Response> } = {},
) {
  const forma = fakeForma(tools, opts.media);
  const host = createFakePluginHost({
    settings: { apiKey: KEY, formaUrl: "https://forma.test", ...opts.settings },
    sdk: opts.sdk,
  });
  await createPlugin({ fetch: forma.fetch, pollMs: 1, ...opts.plugin })(host.bb);
  return { bb: host.bb, h: host.harness, forma };
}

export async function until(cond: () => boolean) {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
  if (!cond()) throw new Error("timed out waiting");
}

/** Run forma_generate and answer the card; resolves with the tool result. */
export async function generate(h: any, args: any, answer?: { approved: boolean } | "cancel") {
  const run = h.behavior.callAgentTool("forma_generate", { modelId: "seedream", prompt: "a red mug", ...args });
  if (answer) {
    await until(() => h.inspection.pendingInteractions.length > 0);
    const id = h.inspection.pendingInteractions[0].id;
    if (answer === "cancel") h.behavior.cancelInteraction(id);
    else h.behavior.submitInteraction(id, answer);
  }
  return run;
}
export const textOf = (r: any) => (typeof r === "string" ? r : r.content.filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n"));
export const takesOf = async (h: any) => ((await h.behavior.callRpc("thread_takes", { threadId: "thread-test" })) as any).takes;
