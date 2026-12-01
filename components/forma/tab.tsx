// The thread's Forma tab: budget, this thread's takes, auto-approve.
import { useState } from "react";
import { useComposer, useRpc, type ExperimentalThreadTabProps } from "@get-bb/plugin-sdk/app";
import type { Take, rpcContract } from "../../server";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { KeySetup } from "./setup";
import { BudgetLine, Spinner, TakeMedia, useOpenTabOnFirstTake, useStatus, useThreadTakes, usd } from "./shared";

const time = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

function SaveControl({ take, threadId }: { take: Take; threadId: string }) {
  const rpc = useRpc<typeof rpcContract>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exists, setExists] = useState(false);

  const save = async (overwrite: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const r = await rpc.call("save_take", { jobId: take.jobId, threadId, overwrite });
      if (!r.ok) {
        setExists(/already exists/.test(r.error ?? ""));
        setError(r.error ?? "Couldn't save.");
      } else setExists(false);
    } catch {
      setError("Couldn't save. Try again.");
    }
    setBusy(false);
  };

  if (take.savedPath && !error)
    return (
      <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground" title={take.savedPath}>
        <Icon name="Check" className="size-3.5 shrink-0" />
        <span className="shrink-0">Saved</span>
        <code className="min-w-0 truncate font-mono text-foreground">{take.savedPath}</code>
      </span>
    );
  return (
    <>
      <Button variant="outline" size="sm" disabled={busy} onClick={() => save(false)}>
        {busy ? <Spinner /> : <Icon name="Download" />} Save to project
      </Button>
      {error ? (
        <span role="alert" className="flex basis-full items-center gap-2 text-xs text-destructive">
          <span className="min-w-0">{error}</span>
          {exists ? (
            <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" disabled={busy} onClick={() => save(true)}>
              Replace it
            </Button>
          ) : null}
        </span>
      ) : null}
    </>
  );
}

function TakeItem({ take, threadId, formaUrl }: { take: Take; threadId: string; formaUrl: string }) {
  const composer = useComposer();
  const done = take.status === "completed";
  const running = take.status === "pending" || take.status === "running";
  return (
    <li className="space-y-2 py-4 first:pt-0">
      <TakeMedia take={take} />
      <div className="flex items-baseline justify-between gap-3">
        <p className="line-clamp-2 min-w-0 text-sm leading-snug">{take.prompt}</p>
        <span className="shrink-0 text-sm font-medium tabular-nums">{usd(take.priceCents)}</span>
      </div>
      <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
        <span>{take.modelName}</span>
        <span aria-hidden>·</span>
        <span>{take.kind === "video" ? "video" : take.kind}</span>
        <span aria-hidden>·</span>
        <span>{time(take.createdAt)}</span>
        {running ? (
          <>
            <span aria-hidden>·</span>
            <span>{take.status === "pending" ? "queued" : "running"}</span>
          </>
        ) : null}
        {take.approvedBy === "auto" ? (
          <>
            <span aria-hidden>·</span>
            <span>auto-approved</span>
          </>
        ) : null}
      </p>
      {take.error ? (
        <p role="alert" className="text-xs text-destructive">
          {take.error}
        </p>
      ) : null}
      {done ? (
        <div className="flex flex-wrap items-center gap-2">
          <SaveControl take={take} threadId={threadId} />
          {take.kind === "image" ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => composer.insert(`asset:${take.jobId}`, { at: "end" })}
            >
              <Icon name="Paperclip" /> Use as reference
            </Button>
          ) : null}
          <Button variant="ghost" size="sm" asChild>
            <a href={formaUrl} target="_blank" rel="noreferrer">
              <Icon name="ExternalLink" /> Open in Forma
            </a>
          </Button>
        </div>
      ) : null}
    </li>
  );
}

const PRESETS = [5, 10, 25];

function AutoApprove({ cents, capCents }: { cents: number; capCents: number | null }) {
  const rpc = useRpc<typeof rpcContract>();
  const [error, setError] = useState<string | null>(null);
  const [custom, setCustom] = useState(false);
  const [draft, setDraft] = useState("");
  const set = async (c: number) => {
    setError(null);
    try {
      const r = await rpc.call("set_auto_approve", { cents: c });
      if (!r.ok) setError(r.error);
      else setCustom(false);
    } catch {
      setError("Couldn't save that. Try again.");
    }
  };
  const isCustom = custom || (cents > 0 && !PRESETS.includes(cents));
  const options = [{ label: "Off", value: 0 }, ...PRESETS.filter((p) => capCents == null || p <= capCents).map((p) => ({ label: usd(p), value: p }))];
  return (
    <section className="space-y-2 border-t border-border pt-4" aria-labelledby="forma-auto">
      <h3 id="forma-auto" className="text-sm font-medium">
        {cents > 0 ? `Approve jobs under ${usd(cents)} without asking` : "Approve small jobs without asking"}
      </h3>
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-labelledby="forma-auto">
        {options.map((o) => (
          <Button
            key={o.value}
            variant="outline"
            size="sm"
            aria-pressed={!isCustom && cents === o.value}
            className={cn("h-7 px-2.5", !isCustom && cents === o.value && "border-foreground")}
            onClick={() => {
              setCustom(false);
              void set(o.value);
            }}
          >
            {o.label}
          </Button>
        ))}
        <Button
          variant="outline"
          size="sm"
          aria-pressed={isCustom}
          className={cn("h-7 px-2.5", isCustom && "border-foreground")}
          onClick={() => {
            setCustom(true);
            setDraft(cents ? (cents / 100).toFixed(2) : "");
          }}
        >
          Custom
        </Button>
      </div>
      {isCustom && custom ? (
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const n = Math.round(parseFloat(draft) * 100);
            if (Number.isFinite(n)) void set(n);
            else setError("Enter an amount like 0.15.");
          }}
        >
          <span className="text-sm text-muted-foreground">$</span>
          <Input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            inputMode="decimal"
            aria-label="Auto-approve amount in dollars"
            className="h-7 w-20 text-xs tabular-nums"
          />
          <Button type="submit" size="sm" className="h-7 px-2.5">
            Set
          </Button>
        </form>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">
          {cents > 0 ? "Cheaper jobs run at once and show up here. Anything above asks first." : "Every job asks first. The daily limit always applies."}
        </p>
      )}
    </section>
  );
}

export function FormaTab({ threadId }: ExperimentalThreadTabProps) {
  const state = useThreadTakes(threadId);
  const status = useStatus();
  useOpenTabOnFirstTake(threadId, state?.takes);

  if (state === null || status === null)
    return (
      <div className="flex items-center gap-2 p-4 text-sm text-muted-foreground" role="status">
        <Spinner /> Loading…
      </div>
    );
  if (!status.configured || !status.keyOk)
    return (
      <div className="h-full overflow-y-auto">
        <KeySetup formaUrl={status.formaUrl} problem={status.configured ? status.error : null} />
      </div>
    );

  const total = state.takes.reduce((sum, t) => sum + t.priceCents, 0);
  return (
    <div className="h-full overflow-y-auto">
      <div className="space-y-5 p-4">
        {state.budget ? <BudgetLine budget={state.budget} /> : null}
        {state.error ? (
          <p role="alert" className="text-sm text-destructive">
            {state.error}
          </p>
        ) : null}
        <section>
          <div className="mb-3 flex items-baseline justify-between">
            <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">This thread</h3>
            {state.takes.length > 0 ? (
              <span className="text-xs text-muted-foreground tabular-nums">
                {state.takes.length} {state.takes.length === 1 ? "take" : "takes"} · {usd(total)}
              </span>
            ) : null}
          </div>
          {state.takes.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
              No takes yet. Ask the agent for an image; you approve each price first.
            </div>
          ) : (
            <ul className="divide-y divide-border">
              {state.takes.map((take) => (
                <TakeItem key={take.jobId} take={take} threadId={threadId} formaUrl={status.formaUrl} />
              ))}
            </ul>
          )}
        </section>
        <AutoApprove cents={state.autoApproveUnderCents} capCents={state.budget?.limitCents ?? null} />
      </div>
    </div>
  );
}
