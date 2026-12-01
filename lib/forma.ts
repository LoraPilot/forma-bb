// Forma's MCP endpoint as a small client: stateless JSON-RPC over POST, the
// bearer key sent only to Forma's own /api/v1/mcp, refusals turned into
// FormaError with Forma's stable code.

export type Fetch = typeof globalThis.fetch;

export type FormaConfig = { apiKey: string; formaUrl: string };

export type McpContent = { type: string; text?: string; data?: string; mimeType?: string };
export type McpResult = {
  structured: any;
  preview: { data: string; mimeType: string } | null;
};

/** A refusal or transport failure. `code` is Forma's (SPEND_LIMIT_REACHED, …) or ours (KEY_INVALID, NETWORK). */
export class FormaError extends Error {
  code: string;
  retryable: boolean;
  extra: Record<string, unknown>;
  constructor(code: string, message: string, retryable = false, extra: Record<string, unknown> = {}) {
    super(message);
    this.code = code;
    this.retryable = retryable;
    this.extra = extra;
  }
}

export const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;

/** The key is sent to this address, so it must be https (http only for a local dev Forma). */
export function normalizeFormaUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new FormaError("INVALID_INPUT", "That is not a web address.");
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local))
    throw new FormaError("INVALID_INPUT", "The Forma address must start with https://.");
  return url.origin;
}

let rpcId = 0;

export function createFormaClient(fetchImpl: Fetch, config: () => FormaConfig) {
  async function call(name: string, args: Record<string, unknown> = {}, override?: FormaConfig, signal?: AbortSignal): Promise<McpResult> {
    const { apiKey, formaUrl } = override ?? config();
    if (!apiKey) throw new FormaError("NO_KEY", "Add your Forma key in the Forma tab.");
    let response: Response;
    try {
      response = await fetchImpl(`${formaUrl.replace(/\/$/, "")}/api/v1/mcp`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${apiKey}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: { name, arguments: args } }),
        signal,
      });
    } catch (cause) {
      if (signal?.aborted) throw cause;
      throw new FormaError("NETWORK", "Couldn't reach Forma.", true);
    }
    if (response.status === 401)
      throw new FormaError("KEY_INVALID", "Forma doesn't accept this key. It may be revoked or mistyped.");
    if (response.status === 429)
      throw new FormaError("RATE_LIMITED", "Forma is rate limiting this account. Wait a minute.", true);
    if (!response.ok) throw new FormaError("SERVICE_UNAVAILABLE", `Forma answered HTTP ${response.status}.`, true);
    const body = (await response.json().catch(() => null)) as {
      result?: { content?: McpContent[]; structuredContent?: any; isError?: boolean };
      error?: { message?: string };
    } | null;
    if (!body || body.error || !body.result)
      throw new FormaError("INTERNAL", body?.error?.message ?? "Forma sent an unreadable answer.", true);
    const { content = [], structuredContent, isError } = body.result;
    if (isError) {
      const s = structuredContent ?? {};
      const { code, message, retryable, next, ...extra } = s;
      throw new FormaError(
        code ?? "INTERNAL",
        message ?? content.find((c) => c.type === "text")?.text ?? "Forma refused.",
        !!retryable,
        { next, ...extra },
      );
    }
    const image = content.find((c) => c.type === "image" && c.data);
    return {
      structured: structuredContent ?? JSON.parse(content.find((c) => c.type === "text")?.text ?? "null"),
      preview: image ? { data: image.data!, mimeType: image.mimeType ?? "image/jpeg" } : null,
    };
  }
  return { call };
}

export type FormaClient = ReturnType<typeof createFormaClient>;

/** What the plugin needs from get_balance. */
export type BalanceView = {
  availableCents: number;
  limitCents: number | null;
  window: string | null;
  spentCents: number;
  leftCents: number | null;
};

export async function getBalance(client: FormaClient, override?: FormaConfig): Promise<BalanceView> {
  const b = (await client.call("get_balance", {}, override)).structured;
  return {
    availableCents: b.availableCents,
    limitCents: b.keyLimit?.limitCents ?? null,
    window: b.keyLimit?.window ?? null,
    spentCents: b.keyLimit?.spentCents ?? 0,
    leftCents: b.keyLimit?.leftCents ?? null,
  };
}

export const NO_LIMIT_MESSAGE =
  "This key has no spending limit. Create one with a daily limit in Forma → Account → API keys → Connect → bb.";

/** Plain wording for a refusal; the code stays in the text so the agent can act on it. */
export function refusalText(error: FormaError, ctx?: { balance?: BalanceView; priceCents?: number }): string {
  const b = ctx?.balance;
  switch (error.code) {
    case "NO_KEY":
      return "Add your Forma key in the Forma tab.";
    case "KEY_INVALID":
    case "KEY_REVOKED":
      return `Forma no longer accepts the key. The person must add a new one in the Forma tab. (${error.code})`;
    case "SPEND_LIMIT_REACHED":
      return `${limitSentence(b)} The person can raise the key's limit in Forma or wait. Don't retry. (SPEND_LIMIT_REACHED)`;
    case "INSUFFICIENT_BALANCE":
      return `The Forma balance is too low${ctx?.priceCents != null && b ? `: ${usd(b.availableCents)} available, this job costs ${usd(ctx.priceCents)}` : ""}. The person can add funds in Forma. Don't retry. (INSUFFICIENT_BALANCE)`;
    case "UNKNOWN_OUTCOME":
      return `Forma couldn't confirm the job; your balance stays reserved; don't retry; contact Forma support with job ${error.extra.jobId ?? "(see Forma)"}. (UNKNOWN_OUTCOME)`;
    case "ACCOUNT_BLOCKED":
      return "The Forma account is blocked. The person must check it in Forma. Don't retry. (ACCOUNT_BLOCKED)";
    default:
      return `${error.message}${error.retryable ? " You may try again shortly." : ""} (${error.code})`;
  }
}

function limitSentence(b?: BalanceView) {
  if (!b || b.limitCents == null) return "The key's Forma limit is reached.";
  const when = b.window === "24 hours" ? "Today's" : "This period's";
  return `${when} Forma limit is reached: ${usd(b.spentCents)} of ${usd(b.limitCents)} spent.`;
}

/** The pre-ask check: null when the job fits, else the refusal to return without a card. */
export function checkAffordable(b: BalanceView, priceCents: number): { code: string; text: string } | null {
  if (b.limitCents == null) return { code: "NO_LIMIT", text: NO_LIMIT_MESSAGE };
  if (priceCents > (b.leftCents ?? 0))
    return {
      code: "SPEND_LIMIT_REACHED",
      text: `${limitSentence(b)} This job costs ${usd(priceCents)}. The person can raise the key's limit in Forma or wait. Don't retry. (SPEND_LIMIT_REACHED)`,
    };
  if (priceCents > b.availableCents)
    return {
      code: "INSUFFICIENT_BALANCE",
      text: `The Forma balance is too low: ${usd(b.availableCents)} available, this job costs ${usd(priceCents)}. The person can add funds in Forma. Don't retry. (INSUFFICIENT_BALANCE)`,
    };
  return null;
}
