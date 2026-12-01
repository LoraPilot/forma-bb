// ::forma-take{job="…"} in an agent reply, and the budget chip above the composer.
import type { ExperimentalThreadContextSegmentInput, ExperimentalThreadContextSegmentProps, PluginMessageDirectiveProps } from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import { TakeMedia, useOpenFormaTab, useOpenTabOnFirstTake, useStatus, useThreadTakes, usd } from "./shared";

export function TakeCard({ attributes, message }: PluginMessageDirectiveProps) {
  const state = useThreadTakes(message.threadId);
  const open = useOpenFormaTab();
  useOpenTabOnFirstTake(message.threadId, state?.takes);
  const take = state?.takes.find((t) => t.jobId === attributes.job);
  if (!attributes.job) return null;
  if (!take)
    return state ? (
      <p className="my-2 text-xs text-muted-foreground">This Forma take is no longer on this server.</p>
    ) : null;
  return (
    <figure className="my-2 w-fit max-w-sm overflow-hidden rounded-lg border border-border bg-card">
      <button type="button" onClick={open} className="block w-full cursor-pointer text-left" aria-label="Open the Forma tab">
        <TakeMedia take={take} className="rounded-none border-0" />
        <figcaption className="flex items-center justify-between gap-3 px-3 py-2 text-xs text-muted-foreground">
          <span className="truncate">{take.modelName}</span>
          <span className="shrink-0 font-medium tabular-nums text-foreground">{usd(take.priceCents)}</span>
        </figcaption>
      </button>
    </figure>
  );
}

/** Row above the composer: "Forma $0.84 / $2.00". Shown only with a working key and takes in this thread. */
export function useChipVisible({ threadId }: ExperimentalThreadContextSegmentInput) {
  const status = useStatus();
  const state = useThreadTakes(threadId);
  return !!status?.configured && status.keyOk && (state?.takes.length ?? 0) > 0;
}

export function BudgetChip({ threadId }: ExperimentalThreadContextSegmentProps) {
  const status = useStatus();
  const state = useThreadTakes(threadId);
  const open = useOpenFormaTab();
  useOpenTabOnFirstTake(threadId, state?.takes);
  const b = status?.budget;
  if (!b) return null;
  const left = b.leftCents;
  return (
    <button
      type="button"
      onClick={open}
      title={`${usd(b.spentCents)} spent${b.limitCents != null ? ` of ${usd(b.limitCents)}` : ""} · balance ${usd(b.balanceCents)}. Open the Forma tab.`}
      className="inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      <Icon name="Sparkles" className="size-3.5" />
      <span className="tabular-nums">
        Forma {usd(b.spentCents)}
        {b.limitCents != null ? ` / ${usd(b.limitCents)}` : ""}
      </span>
      {left === 0 ? <span className="text-destructive">limit reached</span> : null}
    </button>
  );
}
