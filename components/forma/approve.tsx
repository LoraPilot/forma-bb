// The price approval card: replaces the composer while a job waits for the person.
import { useEffect, useRef, useState } from "react";
import { experimental_useQuestionFormHost, type PluginPendingInteractionProps } from "@get-bb/plugin-sdk/app";
import type { ApprovalPayload } from "../../server";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { KeySetup } from "./setup";
import { limitPhrase, useStatus, usd } from "./shared";

export function ApprovePrice({ interaction, submit, cancel }: PluginPendingInteractionProps) {
  const p = interaction.payload as unknown as ApprovalPayload;
  const status = useStatus();
  const host = experimental_useQuestionFormHost();
  const [busy, setBusy] = useState(false);
  const answer = useRef<(approved: boolean) => void>(() => {});

  const over = p.budget.limitCents != null && p.after.spentCents > p.budget.limitCents;
  answer.current = (approved: boolean) => {
    if (busy || (approved && over)) return;
    setBusy(true);
    submit({ approved }).catch(() => setBusy(false));
  };

  // Enter approves, Esc declines, using the host's own bindings.
  useEffect(
    () =>
      host.registerActionHandler((action) => {
        if (action === "submit") answer.current(true);
        else if (action === "cancel") answer.current(false);
        else return false;
        return true;
      }),
    [host],
  );
  const hint = (action: "submit" | "cancel") => host.actionShortcuts.get(action)?.label;

  // A key that stopped working while the card waits: say so instead of asking to pay.
  if (status && (!status.configured || !status.keyOk))
    return (
      <div className="p-1" data-question-form>
        <KeySetup formaUrl={status.formaUrl} problem={status.configured ? status.error : null} compact />
        <div className="mt-3 flex justify-end">
          <Button variant="ghost" size="sm" onClick={() => void cancel()}>
            Dismiss
          </Button>
        </div>
      </div>
    );

  const kindWord = p.kind === "video" ? "video" : p.kind === "audio" ? "audio" : "image";
  return (
    <div className="px-1 py-1" data-question-form role="group" aria-label="Approve Forma price">
      <div className="flex items-start justify-between gap-6">
        <div className="min-w-0 space-y-1.5">
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Icon name="Sparkles" className="size-3.5 shrink-0" />
            <span className="truncate">
              Forma · {p.modelName} · {kindWord}
            </span>
          </p>
          <p className="line-clamp-2 text-sm leading-snug">{p.prompt}</p>
        </div>
        <div className="shrink-0 text-right">
          <p className="text-2xl font-semibold tabular-nums leading-none">{usd(p.priceCents)}</p>
          <p className="mt-1 text-xs text-muted-foreground">exact price</p>
        </div>
      </div>
      <div className="mt-3 flex items-center justify-between gap-3 border-t border-border pt-3">
        <p className={cn("text-xs tabular-nums", over ? "text-destructive" : "text-muted-foreground")}>
          {over
            ? `Over today's limit (${usd(p.budget.limitCents ?? 0)})`
            : p.budget.limitCents != null
              ? `After this: ${usd(p.after.spentCents)} ${limitPhrase(p.budget)}`
              : `After this: balance ${usd(p.after.balanceCents)}`}
          {p.kind === "video" ? " · video can take a few minutes" : ""}
        </p>
        <div className="flex shrink-0 gap-2">
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => answer.current(false)}>
            Decline
            {hint("cancel") ? <kbd className="ml-1 font-sans text-[10px] text-muted-foreground">{hint("cancel")}</kbd> : null}
          </Button>
          <Button size="sm" disabled={busy || over} onClick={() => answer.current(true)}>
            Approve {usd(p.priceCents)}
            {hint("submit") ? <kbd className="ml-1 font-sans text-[10px] opacity-70">{hint("submit")}</kbd> : null}
          </Button>
        </div>
      </div>
    </div>
  );
}
