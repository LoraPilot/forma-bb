// Forma for bb: the thread's Forma tab, the price approval card, the take card
// in the reply, the budget chip above the composer and the key setup on the
// plugin's settings page. Each surface lives in components/forma/.
import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { ApprovePrice } from "./components/forma/approve";
import { KeySetup } from "./components/forma/setup";
import { useStatus } from "./components/forma/shared";
import { FormaTab } from "./components/forma/tab";
import { BudgetChip, TakeCard, useChipVisible } from "./components/forma/take-card";

function SettingsSection() {
  const status = useStatus();
  if (!status) return null;
  if (!status.configured || !status.keyOk)
    return <KeySetup formaUrl={status.formaUrl} problem={status.configured ? status.error : null} compact />;
  return (
    <p className="text-sm text-muted-foreground">
      Connected. Open the Forma tab in any thread to see spending and set auto-approve. To change the key, save a new one
      with <code className="font-mono text-foreground">bb plugin config forma set apiKey …</code>.
    </p>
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
  app.slots.experimental_threadContextSegment({
    id: "budget",
    title: "Forma budget",
    group: "2_forma",
    summary: BudgetChip,
    useVisible: useChipVisible,
  });
  app.slots.settingsSection({
    id: "key",
    title: "Forma key",
    description: "The key that pays for jobs. It stays on this bb server.",
    component: SettingsSection,
  });
});
