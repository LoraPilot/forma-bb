import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JOB, KEY, balance, completed, generate, model, quote, setup, takesOf, textOf } from "./helpers.ts";

const thread = { environmentPath: "/work/site", environmentHostId: "host-1" };
const withFiles = (write: (a: any) => any) => ({
  threads: { get: async () => thread },
  files: { write },
});
const tools = {
  get_model: () => model(),
  quote: () => quote(5),
  get_balance: () => balance(),
  generate: () => completed(5),
  get_job: () => completed(5, { url: "https://media.example/full.png" }, []),
};
const media = { "https://media.example/full.png": () => new Response("full-png", { headers: { "content-type": "image/png" } }) };

async function withTake(write: (a: any) => any) {
  const ctx = await setup(tools, { sdk: withFiles(write), media });
  await generate(ctx.h, { prompt: "A Red Mug, on a table!" }, { approved: true });
  return ctx;
}

test("save: writes into the checkout at the default path, using a fresh link without the key", async () => {
  const writes: any[] = [];
  const { h, forma } = await withTake(async (a) => (writes.push(a), { outcome: "written", sha256: "x", sizeBytes: 8 }));
  const r: any = await h.behavior.callAgentTool("forma_save", { jobId: JOB });
  assert.ok(!r.isError, textOf(r));
  const rel = `assets/forma/a-red-mug-on-a-table-${JOB.slice(0, 8)}.png`;
  assert.equal(textOf(r), `Saved to ${rel}`);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].path, `/work/site/${rel}`);
  assert.equal(writes[0].rootPath, "/work/site");
  assert.equal(writes[0].hostId, "host-1");
  assert.equal(writes[0].createParents, true);
  assert.equal(writes[0].contentEncoding, "base64");
  assert.equal(writes[0].expectedSha256, null);
  assert.equal(Buffer.from(writes[0].content, "base64").toString(), "full-png");
  assert.equal(forma.mediaRequests.at(-1)!.headers.get("authorization"), null);
  assert.equal((await takesOf(h))[0].savedPath, rel);
});

test("save: refuses paths outside the checkout and an existing file", async () => {
  const writes: any[] = [];
  const { h } = await withTake(async (a) => (writes.push(a), { outcome: "conflict", currentSha256: "abc" }));
  for (const bad of ["../x.png", "/etc/passwd", "a/../../x.png", "a\0b.png", "C:/x.png", "a\\..\\b.png", "."]) {
    const r: any = await h.behavior.callAgentTool("forma_save", { jobId: JOB, path: bad });
    assert.equal(r.isError, true, bad);
  }
  assert.equal(writes.length, 0);
  const rpc = (await h.behavior.callRpc("save_take", { jobId: JOB, threadId: "thread-test", path: "../x.png" })) as any;
  assert.equal(rpc.ok, false);
  const exists: any = await h.behavior.callAgentTool("forma_save", { jobId: JOB, path: "assets/a.png" });
  assert.equal(exists.isError, true);
  assert.match(textOf(exists), /already exists/);
  assert.equal(writes[0].expectedSha256, null);
  await h.behavior.callAgentTool("forma_save", { jobId: JOB, path: "assets/a.png", overwrite: true });
  assert.ok(!("expectedSha256" in writes[1]));
});

test("key setup: refuses a key without a limit and a 401, saves a limited one, never returns the key", async () => {
  const noLimit = await setup({ get_balance: () => balance({ limit: null }) }, { settings: { apiKey: "" } });
  const r1: any = await noLimit.h.behavior.callRpc("set_key", { apiKey: "forma_new" });
  assert.equal(r1.ok, false);
  assert.equal(r1.error, "This key has no spending limit. Create one with a daily limit in Forma → Account → API keys → Connect → bb.");

  const bad = await setup({ get_balance: () => balance() }, { settings: { apiKey: "" } });
  const r2: any = await bad.h.behavior.callRpc("set_key", { apiKey: "bad-key" });
  assert.equal(r2.ok, false);
  assert.match(r2.error, /doesn't accept this key|no longer accepts/i);

  const good = await setup({ get_balance: () => balance({ limit: 200, spent: 30 }) }, { settings: { apiKey: "" } });
  const r3: any = await good.h.behavior.callRpc("set_key", { apiKey: "forma_new" });
  assert.equal(r3.ok, true);
  assert.equal(r3.budget.limitCents, 200);
  assert.equal(good.forma.calls[0]!.auth, "Bearer forma_new"); // validated with the candidate key
  const status: any = await good.h.behavior.callRpc("status", {});
  assert.deepEqual([status.configured, status.keyOk, status.budget.spentCents], [true, true, 30]);
  for (const out of [r1, r2, r3, status]) assert.ok(!JSON.stringify(out).includes("forma_new"));
  assert.ok(!JSON.stringify(good.h.logEntries).includes("forma_new"));
  assert.equal(good.forma.calls.at(-1)!.auth, "Bearer forma_new"); // status used the saved key
});

test("a key that was never saved is not used when validation fails", async () => {
  const bad = await setup({ get_balance: () => balance({ limit: null }) }, { settings: { apiKey: KEY } });
  await bad.h.behavior.callRpc("set_key", { apiKey: "forma_other" });
  const status: any = await bad.h.behavior.callRpc("status", {});
  assert.equal(bad.forma.calls.at(-1)!.auth, `Bearer ${KEY}`);
  assert.equal(status.configured, true);
});

test("auto-approve is capped at $1 and at the key's limit", async () => {
  const { h } = await setup({ get_balance: () => balance({ limit: 50 }) });
  assert.equal(((await h.behavior.callRpc("set_auto_approve", { cents: 60 })) as any).ok, false);
  assert.equal(((await h.behavior.callRpc("set_auto_approve", { cents: -1 })) as any).ok, false);
  assert.equal(((await h.behavior.callRpc("set_auto_approve", { cents: 20 })) as any).autoApproveUnderCents, 20);
  assert.equal(((await h.behavior.callRpc("status", {})) as any).autoApproveUnderCents, 20);
  const big = await setup({ get_balance: () => balance({ limit: 1000 }) });
  assert.equal(((await big.h.behavior.callRpc("set_auto_approve", { cents: 101 })) as any).ok, false);
});

test("SDK is pinned to 0.6.132 and the plugin to bb 0.49 only", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const installed = JSON.parse(readFileSync(new URL("../node_modules/@get-bb/plugin-sdk/package.json", import.meta.url), "utf8"));
  assert.equal(pkg.devDependencies["@get-bb/plugin-sdk"], "0.6.132");
  assert.equal(installed.version, "0.6.132");
  assert.equal(pkg.engines.bb, ">=0.49 <0.50");
});
