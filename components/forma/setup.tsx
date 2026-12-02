// The calm key-setup view: shown in the tab, the approval card and the plugin's settings page.
import { useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "../../server";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function KeySetup({ formaUrl, problem, compact }: { formaUrl: string; problem?: string | null; compact?: boolean }) {
  const rpc = useRpc<typeof rpcContract>();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shown = error ?? problem ?? null;

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await rpc.call("set_key", { apiKey: key });
      if (!r.ok) setError(/KEY_INVALID/.test(r.error ?? "") ? "Forma doesn't recognise that key. Copy it again from Forma." : (r.error ?? "That key didn't work."));
      else setKey("");
    } catch {
      setError("Couldn't reach the plugin. Try again.");
    }
    setBusy(false);
  };

  return (
    <form
      className={compact ? "space-y-3" : "space-y-4 p-4"}
      onSubmit={(e) => {
        e.preventDefault();
        if (key.trim() && !busy) void save();
      }}
    >
      <div className="space-y-1">
        <h3 className="text-sm font-medium">Connect Forma</h3>
        <p className="text-sm text-muted-foreground">
          Let agents make images and video with Forma. Every job shows its exact price and waits for your approval, under a
          daily limit you set.
        </p>
      </div>
      <ol className="list-decimal space-y-1 pl-4 text-sm text-muted-foreground marker:text-muted-foreground/70">
        <li>
          <a
            href={`${formaUrl.replace(/\/+$/, "")}/`}
            target="_blank"
            rel="noreferrer"
            className="text-foreground underline underline-offset-2"
          >
            Create a key in Forma
          </a>
          : Account → API keys → New key, with a daily spending limit ($2 a day is plenty).
        </li>
        <li>Paste it here.</li>
      </ol>
      <div className="flex gap-2">
        <Input
          type="password"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder="forma_…"
          aria-label="Forma key"
          aria-invalid={shown ? true : undefined}
          spellCheck={false}
          className="h-8 min-w-0 flex-1 font-mono text-xs"
        />
        <Button type="submit" size="sm" disabled={busy || !key.trim()}>
          {busy ? "Checking…" : "Save key"}
        </Button>
      </div>
      {shown ? (
        <p role="alert" className="text-sm text-destructive">
          {shown}
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground">The key stays on this bb server and never reaches the page or the agent.</p>
    </form>
  );
}
