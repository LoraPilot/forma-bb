// Forma for bb (spike): the thread's Forma tab, the price approval card that
// replaces the composer while a job waits, and the inline take card.
import { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";
import {
  definePluginApp,
  experimental_usePluginId,
  useRealtime,
  useRpc,
  type ExperimentalThreadTabProps,
  type PluginMessageDirectiveProps,
  type PluginPendingInteractionProps,
} from "@get-bb/plugin-sdk/app";
import type { ApprovalPayload, Budget, Take, rpcContract } from "./server";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;

function previewUrl(pluginId: string, jobId: string) {
  return `/api/v1/plugins/${pluginId}/http/preview?job=${encodeURIComponent(jobId)}`;
}

function BudgetLine({ budget }: { budget: Budget }) {
  const pct = budget.limitCents ? Math.min(100, (budget.spentCents / budget.limitCents) * 100) : 0;
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between text-sm">
        <span>
          <span className="font-medium tabular-nums">{usd(budget.spentCents)}</span>
          <span className="text-muted-foreground">
            {budget.limitCents != null ? ` of ${usd(budget.limitCents)} today` : " spent"}
          </span>
        </span>
        <span className="text-xs text-muted-foreground tabular-nums">balance {usd(budget.balanceCents)}</span>
      </div>
      {budget.limitCents != null ? (
        <div className="h-1 overflow-hidden rounded-full bg-muted">
          <div className="h-full rounded-full bg-foreground/70" style={{ width: `${pct}%` }} />
        </div>
      ) : null}
    </div>
  );
}

function useThreadTakes(threadId: string) {
  const rpc = useRpc<typeof rpcContract>();
  const [state, setState] = useState<Awaited<ReturnType<typeof rpc.call<"thread_takes">>> | null>(null);
  const refetch = useCallback(() => {
    rpc.call("thread_takes", { threadId }).then(setState, () => {});
  }, [rpc, threadId]);
  useEffect(refetch, [refetch]);
  useRealtime("takes-changed", refetch);
  return state;
}

function TakeRow({ take }: { take: Take }) {
  const pluginId = experimental_usePluginId();
  return (
    <li className="flex gap-3 py-3">
      <img
        src={previewUrl(pluginId, take.jobId)}
        alt=""
        className="size-16 shrink-0 rounded-md bg-muted object-cover"
      />
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="line-clamp-2 text-sm leading-snug">{take.prompt}</p>
        <p className="text-xs text-muted-foreground">
          {take.modelName} · {new Date(take.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
          {take.approvedBy === "auto" ? " · auto-approved" : ""}
        </p>
      </div>
      <span className="shrink-0 text-sm font-medium tabular-nums">{usd(take.priceCents)}</span>
    </li>
  );
}

function Quiet({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
      {children}
    </div>
  );
}

function FormaTab({ threadId }: ExperimentalThreadTabProps) {
  const state = useThreadTakes(threadId);
  const total = state?.takes.reduce((sum, t) => sum + t.priceCents, 0) ?? 0;
  return (
    <div className="h-full overflow-y-auto">
      <div className="space-y-5 p-4">
        {state === null ? (
          <Quiet>Loading…</Quiet>
        ) : state.error ? (
          <p role="alert" className="text-sm text-destructive">{state.error}</p>
        ) : state.budget ? (
          <BudgetLine budget={state.budget} />
        ) : null}
        <section className="space-y-1">
          <div className="flex items-baseline justify-between">
            <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">This thread</h3>
            {state && state.takes.length > 0 ? (
              <span className="text-xs text-muted-foreground tabular-nums">
                {state.takes.length} {state.takes.length === 1 ? "take" : "takes"} · {usd(total)}
              </span>
            ) : null}
          </div>
          {state && state.takes.length === 0 ? (
            <Quiet>No takes yet. Ask the agent for an image; you approve each price first.</Quiet>
          ) : (
            <ul className="divide-y divide-border">
              {state?.takes.map((take) => <TakeRow key={take.jobId} take={take} />)}
            </ul>
          )}
        </section>
        {state ? (
          <p className="text-xs text-muted-foreground">
            {state.autoApproveUnderCents > 0
              ? `Jobs under ${usd(state.autoApproveUnderCents)} run without asking.`
              : "Every paid job asks for your approval."}
          </p>
        ) : null}
      </div>
    </div>
  );
}

/** Replaces the composer while forma_generate waits for the person. */
function ApprovePrice({ interaction, submit, cancel }: PluginPendingInteractionProps) {
  const p = interaction.payload as unknown as ApprovalPayload;
  const [busy, setBusy] = useState(false);
  const after = p.budget.spentCents + p.priceCents;
  const over = p.budget.limitCents != null && after > p.budget.limitCents;
  return (
    <div className="rounded-xl border border-border bg-card p-4 shadow-sm" data-question-form>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 space-y-1">
          <p className="text-xs text-muted-foreground">
            <Icon name="Sparkles" className="mr-1 inline size-3.5 align-[-2px]" />
            Forma · {p.modelName}
          </p>
          <p className="line-clamp-2 text-sm">{p.prompt}</p>
        </div>
        <div className="shrink-0 text-right">
          <p className="text-2xl font-semibold tabular-nums leading-none">{usd(p.priceCents)}</p>
          <p className="mt-1 text-xs text-muted-foreground">exact price</p>
        </div>
      </div>
      <div className="mt-3 flex items-center justify-between gap-3 border-t border-border pt-3">
        <p className={cn("text-xs tabular-nums", over ? "text-destructive" : "text-muted-foreground")}>
          {p.budget.limitCents != null
            ? `${usd(after)} of ${usd(p.budget.limitCents)} today after this`
            : `Balance ${usd(p.budget.balanceCents)}`}
        </p>
        <div className="flex gap-2">
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              submit({ approved: false }).catch(() => setBusy(false));
            }}
          >
            Decline
          </Button>
          <Button
            size="sm"
            disabled={busy || over}
            onClick={() => {
              setBusy(true);
              submit({ approved: true }).catch(() => setBusy(false));
            }}
          >
            Approve {usd(p.priceCents)}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** ::forma-take{job="…"} in an agent reply: the result at its real aspect, with its price. */
function TakeCard({ attributes, message }: PluginMessageDirectiveProps) {
  const pluginId = experimental_usePluginId();
  const state = useThreadTakes(message.threadId);
  const take = state?.takes.find((t) => t.jobId === attributes.job);
  if (!attributes.job) return null;
  return (
    <figure className="my-2 w-fit max-w-sm overflow-hidden rounded-lg border border-border bg-card">
      <img src={previewUrl(pluginId, attributes.job)} alt={take?.prompt ?? ""} className="block max-h-80 w-auto" />
      {take ? (
        <figcaption className="flex items-center justify-between gap-3 px-3 py-2 text-xs text-muted-foreground">
          <span className="truncate">{take.modelName}</span>
          <span className="font-medium tabular-nums text-foreground">{usd(take.priceCents)}</span>
        </figcaption>
      ) : null}
    </figure>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_tab({
    context: { kind: "thread" },
    availability: "fixed",
    id: "forma",
    title: "Forma",
    icon: "Sparkles",
    component: FormaTab,
    layout: "flush",
  });
  app.slots.pendingInteraction({ id: "approve-price", component: ApprovePrice });
  app.slots.messageDirective({ id: "forma-take", component: TakeCard });
});
