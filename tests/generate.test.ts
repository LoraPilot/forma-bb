import { test } from "node:test";
import assert from "node:assert/strict";
import { JOB, KEY, PNG, balance, completed, fakeForma, generate, model, ok, quote, refuse, setup, takesOf, textOf, until } from "./helpers.ts";

const base = (cents: number, extra: Record<string, any> = {}) => ({
  get_model: () => model(),
  quote: () => quote(cents),
  get_balance: () => balance(),
  generate: () => completed(cents),
  ...extra,
});

test("approve: generate is capped at the quoted price, take stored, preview served", async () => {
  const { h, forma } = await setup(base(5));
  const result: any = await generate(h, {}, { approved: true });
  assert.ok(!result.isError);
  const gen = forma.callsTo("generate");
  assert.equal(gen.length, 1);
  assert.equal(gen[0]!.args.maxCostCents, 5);
  assert.equal(gen[0]!.args.quoteId, "q-1");
  assert.match(textOf(result), new RegExp(`::forma-take\\{job="${JOB}"\\}`));
  assert.ok(result.content.some((c: any) => c.type === "image"));

  const { takes, budget } = (await h.behavior.callRpc("thread_takes", { threadId: "thread-test" })) as any;
  assert.equal(takes.length, 1);
  assert.deepEqual([takes[0].jobId, takes[0].status, takes[0].approvedBy, takes[0].priceCents, takes[0].kind], [JOB, "completed", "person", 5, "image"]);
  assert.equal(budget.limitCents, 200);

  const res = await h.behavior.fetchHttp("GET", `/media?job=${JOB}&variant=preview`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "image/jpeg");
  assert.equal(Buffer.from(await res.arrayBuffer()).toString("base64"), PNG);
  assert.equal((await h.behavior.fetchHttp("GET", `/media?job=nope`)).status, 404);
  assert.ok(h.inspection.realtimeSignals.some((s: any) => s.channel === "takes-changed"));
});

test("the card carries price, model and the budget after this job", async () => {
  const { h } = await setup(base(5));
  const run = h.behavior.callAgentTool("forma_generate", { modelId: "seedream", prompt: "a red mug" });
  await until(() => h.inspection.pendingInteractions.length > 0);
  const card: any = h.inspection.pendingInteractions[0];
  assert.equal(card.rendererId, "approve-price");
  assert.equal(card.payload.priceCents, 5);
  assert.equal(card.payload.after.spentCents, 5);
  assert.equal(card.payload.after.leftCents, 195);
  h.behavior.cancelInteraction(card.id);
  await run;
});

test("decline and cancel: no generate call, error result", async () => {
  for (const answer of [{ approved: false }, "cancel"] as const) {
    const { h, forma } = await setup(base(5));
    const result: any = await generate(h, {}, answer);
    assert.equal(result.isError, true);
    assert.match(textOf(result), /^Declined\. Nothing was charged\. Don't retry unless the person asks\./);
    assert.equal(forma.callsTo("generate").length, 0);
  }
});

test("auto-approve: strictly under the limit skips the card; at the limit asks", async () => {
  const under = await setup(base(5), { settings: { autoApproveUnderCents: 10 } });
  const result: any = await under.h.behavior.callAgentTool("forma_generate", { modelId: "seedream", prompt: "x" });
  assert.equal(under.h.inspection.pendingInteractions.length, 0);
  assert.ok(!result.isError);
  assert.equal(under.forma.callsTo("generate")[0]!.args.maxCostCents, 5);
  assert.equal((await takesOf(under.h))[0].approvedBy, "auto");

  const equal = await setup(base(10), { settings: { autoApproveUnderCents: 10 } });
  const run = equal.h.behavior.callAgentTool("forma_generate", { modelId: "seedream", prompt: "x" });
  await until(() => equal.h.inspection.pendingInteractions.length > 0);
  assert.equal(equal.forma.callsTo("generate").length, 0);
  equal.h.behavior.cancelInteraction((equal.h.inspection.pendingInteractions[0] as any).id);
  await run;
});

test("price above what the key has left: refused before any card, no generate", async () => {
  const { h, forma } = await setup(base(5, { get_balance: () => balance({ limit: 200, spent: 198 }) }));
  const result: any = await h.behavior.callAgentTool("forma_generate", { modelId: "seedream", prompt: "x" });
  assert.equal(result.isError, true);
  assert.match(textOf(result), /Today's Forma limit is reached: \$1\.98 of \$2\.00 spent\. This job costs \$0\.05/);
  assert.match(textOf(result), /SPEND_LIMIT_REACHED/);
  assert.equal(h.inspection.pendingInteractions.length, 0);
  assert.equal(forma.callsTo("generate").length, 0);
});

test("price above the balance: INSUFFICIENT_BALANCE without a card", async () => {
  const { h, forma } = await setup(base(5, { get_balance: () => balance({ available: 3 }) }));
  const result: any = await h.behavior.callAgentTool("forma_generate", { modelId: "seedream", prompt: "x" });
  assert.match(textOf(result), /INSUFFICIENT_BALANCE/);
  assert.equal(h.inspection.pendingInteractions.length, 0);
  assert.equal(forma.callsTo("generate").length, 0);
});

test("generate refusals are mapped: SPEND_LIMIT_REACHED and UNKNOWN_OUTCOME", async () => {
  const limit = await setup(base(5, { generate: () => refuse("SPEND_LIMIT_REACHED", "limit") }));
  const r1: any = await generate(limit.h, {}, { approved: true });
  assert.equal(r1.isError, true);
  assert.match(textOf(r1), /SPEND_LIMIT_REACHED/);

  const unknown = await setup(base(5, { generate: () => refuse("UNKNOWN_OUTCOME", "x", { jobId: JOB }) }));
  const r2: any = await generate(unknown.h, {}, { approved: true });
  assert.equal(r2.isError, true);
  assert.match(textOf(r2), new RegExp(`balance stays reserved; don't retry; contact Forma support with job ${JOB}`));
  assert.equal((await takesOf(unknown.h))[0].status, "unknown");
});

test("a failed job says nothing was charged and marks the take failed", async () => {
  const { h } = await setup(base(5, { generate: () => ok({ jobId: JOB, status: "FAILED", error: "The provider rejected it." }) }));
  const r: any = await generate(h, {}, { approved: true });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /Nothing was charged/);
  assert.equal((await takesOf(h))[0].status, "failed");
});

test("video: pending generate is polled until completed and the file is cached", async () => {
  let polls = 0;
  const { h, forma } = await setup(
    base(40, {
      get_model: () => model({ kind: "video", workflows: ["text-to-video"] }),
      generate: () => ok({ jobId: JOB, status: "IN_PROGRESS", priceCents: 40 }),
      get_job: () => (++polls < 3 ? ok({ jobId: JOB, status: "IN_PROGRESS" }) : completed(40, { url: "https://media.example/v.mp4" }, [])),
    }),
    { media: { "https://media.example/v.mp4": () => new Response("video-bytes", { headers: { "content-type": "video/mp4" } }) } },
  );
  const r: any = await generate(h, {}, { approved: true });
  assert.equal(forma.callsTo("quote")[0]!.args.workflow, "text-to-video");
  assert.ok(!r.isError);
  assert.equal(forma.callsTo("get_job").length, 3);
  assert.equal(forma.mediaRequests.length, 1);
  const res = await h.behavior.fetchHttp("GET", `/media?job=${JOB}&variant=file`);
  assert.equal(res.headers.get("content-type"), "video/mp4");
  assert.equal(await res.text(), "video-bytes");
  const take = (await takesOf(h))[0];
  assert.deepEqual([take.kind, take.status], ["video", "completed"]);
});

test("a job still running at the wait limit returns the job id, not an error", async () => {
  const { h } = await setup(
    base(40, { generate: () => ok({ jobId: JOB, status: "IN_PROGRESS" }), get_job: () => ok({ jobId: JOB, status: "IN_PROGRESS" }) }),
    { plugin: { maxWaitMs: 20 } },
  );
  const r: any = await generate(h, {}, { approved: true });
  assert.ok(!r.isError);
  assert.match(textOf(r), /Still running/);
  assert.match(textOf(r), new RegExp(JOB));
});

test("the bearer key goes only to Forma, never to a media url", async () => {
  const { h, forma } = await setup(
    base(40, { get_model: () => model({ kind: "video" }), generate: () => completed(40, { url: "https://cdn.other/v.mp4" }, []) }),
    { media: { "https://cdn.other/v.mp4": () => new Response("v", { headers: { "content-type": "video/mp4" } }) } },
  );
  await generate(h, {}, { approved: true });
  assert.equal(forma.mediaRequests.length, 1);
  assert.equal(forma.mediaRequests[0]!.url, "https://cdn.other/v.mp4");
  assert.equal(forma.mediaRequests[0]!.headers.get("authorization"), null);
  assert.ok(!(() => { const o: string[] = []; forma.mediaRequests[0]!.headers.forEach((v, k) => o.push(k + v)); return o.join(); })().includes(KEY));
  assert.ok(forma.calls.every((c) => c.auth === `Bearer ${KEY}`));
});

test("no key: tools say so without calling Forma", async () => {
  const { h, forma } = await setup(base(5), { settings: { apiKey: "" } });
  const r: any = await h.behavior.callAgentTool("forma_generate", { modelId: "seedream", prompt: "x" });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /Add your Forma key in the Forma tab/);
  assert.equal(forma.calls.length, 0);
  assert.equal(h.needsConfigurationMessages.length, 1);
});

test("auto-approve: a hand-edited setting above $1 or the key's limit still asks", async () => {
  const { h, forma } = await setup(base(150, { get_balance: () => balance({ limit: 500 }) }), { settings: { autoApproveUnderCents: 500 } });
  const run = h.behavior.callAgentTool("forma_generate", { modelId: "seedream", prompt: "x" });
  await until(() => h.inspection.pendingInteractions.length > 0);
  assert.equal(forma.callsTo("generate").length, 0);
  h.behavior.cancelInteraction((h.inspection.pendingInteractions[0] as any).id);
  await run;
});

test("a transport failure after submitting never invites a retry", async () => {
  const { h } = await setup(base(5, { generate: () => { throw new Error("socket hang up"); } }));
  const result: any = await generate(h, {}, { approved: true });
  assert.equal(result.isError, true);
  assert.match(textOf(result), /may be running\. Don't retry/);
  assert.doesNotMatch(textOf(result), /try again/);
});

test("forma_job only reads jobs made in this thread", async () => {
  const { h } = await setup(base(5, { get_job: () => completed(5) }));
  await generate(h, {}, { approved: true });
  const other: any = await h.behavior.callAgentTool("forma_job", { jobId: JOB }, { threadId: "thread-other" });
  assert.equal(other.isError, true);
  const own: any = await h.behavior.callAgentTool("forma_job", { jobId: JOB });
  assert.ok(!own.isError);
});

test("a 5xx after submitting never invites a retry either", async () => {
  const inner = fakeForma(base(5));
  const fetch = (async (input: any, init?: RequestInit) =>
    init?.body && JSON.parse(String(init.body)).params?.name === "generate"
      ? new Response("bad gateway", { status: 502 })
      : inner.fetch(input, init)) as typeof globalThis.fetch;
  const { h } = await setup({}, { plugin: { fetch } });
  const result: any = await generate(h, {}, { approved: true });
  assert.equal(result.isError, true);
  assert.match(textOf(result), /may be running\. Don't retry/);
  assert.doesNotMatch(textOf(result), /try again/);
});

test("multi-workflow models need an explicit workflow before quoting", async () => {
  const workflows = ["text-to-image", "image-to-image"];
  const { h, forma } = await setup(base(5, { get_model: () => model({ workflows }) }), { settings: { autoApproveUnderCents: 10 } });
  const missing = await generate(h, {});
  assert.equal(missing.isError, true);
  for (const workflow of workflows) assert.ok(textOf(missing).includes(workflow));
  assert.equal(forma.callsTo("quote").length, 0);
  assert.equal(forma.callsTo("generate").length, 0);

  const chosen = await generate(h, { workflow: "image-to-image" });
  assert.ok(!chosen.isError);
  assert.equal(forma.callsTo("quote")[0]!.args.workflow, "image-to-image");
});

for (const expiry of ["before submit", "server refusal"]) {
  test(`expired quote (${expiry}): reuse request ID and approve the refreshed price`, async () => {
    const { h, forma } = await setup(base(5, {
      quote: ({ requestId }: any) => requestId
        ? quote(8, "q-2")
        : quote(5, "q-1", expiry === "before submit" ? new Date(0).toISOString() : undefined),
      generate: ({ quoteId }: any) => quoteId === "q-1"
        ? refuse("QUOTE_EXPIRED", "Expired", { retryable: true })
        : completed(8),
    }), { settings: { autoApproveUnderCents: 10 } });
    const run = generate(h, { inputs: { size: "1024*1024" } });
    await until(() => h.inspection.pendingInteractions.length > 0);
    const card = h.inspection.pendingInteractions[0] as any;
    assert.equal(card.payload.priceCents, 8);
    const first = forma.callsTo("quote")[0]!.args;
    assert.deepEqual(forma.callsTo("quote").map(c => c.args), [first, { ...first, requestId: "r-1" }]);
    const initialSubmits = expiry === "before submit" ? [] : [{ quoteId: "q-1", maxCostCents: 5 }];
    assert.deepEqual(forma.callsTo("generate").map(c => c.args), initialSubmits);
    h.behavior.submitInteraction(card.id, { approved: true });
    assert.ok(!(await run).isError);
    assert.deepEqual(forma.callsTo("generate").map(c => c.args), [...initialSubmits, { quoteId: "q-2", maxCostCents: 8 }]);
    assert.equal((await takesOf(h))[0].approvedBy, "person");
  });
}

test("a second expiry stops after one refresh and reports that nothing was charged", async () => {
  const { h, forma } = await setup(base(5, {
    generate: () => refuse("QUOTE_EXPIRED", "Expired", { retryable: true }),
  }), { settings: { autoApproveUnderCents: 10 } });
  const result = await generate(h, {}, { approved: true });
  assert.equal(result.isError, true);
  assert.match(textOf(result), /Nothing was charged.*QUOTE_EXPIRED/);
  assert.equal(forma.callsTo("quote").length, 2);
  assert.equal(forma.callsTo("generate").length, 2);
  assert.equal((await takesOf(h)).length, 0);
});
