// Pieces the Forma surfaces share: money, data hooks, media, the budget line.
import { useCallback, useEffect, useState } from "react";
import {
  experimental_useAppPanel,
  experimental_usePluginId,
  useRealtime,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import type { Budget, Take, rpcContract } from "../../server";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

export const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;

/** "of $2.00 today" for the 24-hour window, "of $20.00 in 30 days" otherwise. */
export function limitPhrase(budget: Pick<Budget, "limitCents" | "window">) {
  if (budget.limitCents == null) return "spent";
  const when = !budget.window || budget.window === "24 hours" ? "today" : `in ${budget.window}`;
  return `of ${usd(budget.limitCents)} ${when}`;
}

export function mediaUrl(pluginId: string, take: Pick<Take, "jobId" | "kind">) {
  const variant = take.kind === "image" ? "preview" : "file";
  return `/api/v1/plugins/${pluginId}/http/media?job=${encodeURIComponent(take.jobId)}&variant=${variant}`;
}

type Rpc = ReturnType<typeof useRpc<typeof rpcContract>>;
export type StatusState = NonNullable<ReturnType<typeof useStatus>>;

/** This thread's takes and the budget; live. Null until the first answer. */
export function useThreadTakes(threadId: string) {
  const rpc = useRpc<typeof rpcContract>();
  const [state, setState] = useState<Awaited<ReturnType<typeof rpc.call<"thread_takes">>> | null>(null);
  const refetch = useCallback(() => {
    rpc.call("thread_takes", { threadId }).then(setState, () => {});
  }, [rpc, threadId]);
  useEffect(refetch, [refetch]);
  useRealtime("takes-changed", refetch);
  return state;
}

/** Key state, budget, auto-approve; live. Null until the first answer. */
export function useStatus() {
  const rpc = useRpc<typeof rpcContract>();
  const [state, setState] = useState<Awaited<ReturnType<typeof rpc.call<"status">>> | null>(null);
  const refetch = useCallback(() => {
    rpc.call("status", {}).then(setState, () => {});
  }, [rpc]);
  useEffect(refetch, [refetch]);
  useRealtime("takes-changed", refetch);
  return state;
}

export const FORMA_TAB = { id: "forma", context: { kind: "thread" }, availability: "fixed" } as const;

/** Opens the thread's Forma tab. */
export function useOpenFormaTab() {
  const panel = experimental_useAppPanel();
  return useCallback(() => panel.openTab({ tab: FORMA_TAB }), [panel]);
}

/**
 * Opens the Forma tab once per thread, the first time a fresh take shows up,
 * so the person finds it without hunting for the panel. Older takes (an old
 * thread opened later) never open it.
 */
export function useOpenTabOnFirstTake(threadId: string, takes: readonly Take[] | undefined) {
  const pluginId = experimental_usePluginId();
  const open = useOpenFormaTab();
  const fresh = takes?.some((t) => Date.now() - t.createdAt < 2 * 60_000) ?? false;
  useEffect(() => {
    if (!fresh) return;
    const key = `${pluginId}:opened:${threadId}`;
    try {
      if (localStorage.getItem(key)) return;
      localStorage.setItem(key, "1");
    } catch {
      return;
    }
    open();
  }, [fresh, open, pluginId, threadId]);
}

export function Spinner({ className }: { className?: string }) {
  return <Icon name="LoaderCircle" className={cn("size-4 animate-spin", className)} />;
}

export function BudgetLine({ budget }: { budget: Budget }) {
  const pct = budget.limitCents ? Math.min(100, (budget.spentCents / budget.limitCents) * 100) : 0;
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span>
          <span className="font-medium tabular-nums">{usd(budget.spentCents)}</span>
          <span className="text-muted-foreground"> {limitPhrase(budget)}</span>
        </span>
        <span className="text-xs text-muted-foreground tabular-nums">balance {usd(budget.balanceCents)}</span>
      </div>
      {budget.limitCents != null ? (
        <div
          className="h-1 overflow-hidden rounded-full bg-muted"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={budget.limitCents}
          aria-valuenow={budget.spentCents}
          aria-label="Spent against the limit"
        >
          <div className="h-full rounded-full bg-foreground/70" style={{ width: `${pct}%` }} />
        </div>
      ) : null}
    </div>
  );
}

/** A take's result at its real aspect, or a quiet box while it runs or when it has none. */
export function TakeMedia({ take, className }: { take: Take; className?: string }) {
  const pluginId = experimental_usePluginId();
  const [broken, setBroken] = useState(false);
  const src = mediaUrl(pluginId, take);
  const box = "flex aspect-video w-full items-center justify-center gap-2 rounded-md border border-border bg-muted text-xs text-muted-foreground";
  if (take.status === "pending" || take.status === "running")
    return (
      <div className={cn(box, className)} role="status">
        <Spinner /> {take.kind === "video" ? "Rendering video…" : "Generating…"}
      </div>
    );
  if (take.status === "failed" || take.status === "unknown")
    return (
      <div className={cn(box, "text-destructive", className)}>
        <Icon name="TriangleAlert" className="size-4" /> {take.status === "failed" ? "Failed" : "Outcome unknown"}
      </div>
    );
  if (broken)
    return (
      <div className={cn(box, className)}>
        <Icon name={take.kind === "video" ? "Film" : "Image"} className="size-4" /> No preview kept
      </div>
    );
  if (take.kind === "audio")
    return <audio src={src} controls preload="metadata" onError={() => setBroken(true)} className={cn("w-full", className)} />;
  return take.kind === "video" ? (
    <video
      src={src}
      muted
      controls
      playsInline
      preload="metadata"
      onError={() => setBroken(true)}
      className={cn("block max-h-72 max-w-full rounded-md border border-border bg-muted", className)}
    />
  ) : (
    <img
      src={src}
      alt={take.prompt}
      onError={() => setBroken(true)}
      className={cn("block max-h-72 max-w-full rounded-md border border-border bg-muted", className)}
    />
  );
}
