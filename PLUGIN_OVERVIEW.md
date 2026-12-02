Ask your agent for an image or a video and **see the exact price before anything is spent**. Forma for bb adds one-click price approval, a running view of today's limit and a tab with your takes to every thread.

## How it works

The agent calls Forma through the plugin. A card replaces the composer with the model, the prompt, the **exact price** and what the day will read afterwards, for example `$0.07 of $2.00 today`. Approve with Enter or decline with Esc. Nothing is charged until you approve.

The result appears in the reply at its real aspect ratio, with model and price. Video plays inline.

## The Forma tab

- Today's spending against your limit, and your balance
- This thread's takes, newest first, with status and price
- **Save to project** writes the file into the project and shows its path
- **Use as reference** and **Open in Forma**
- Optional auto-approve for small jobs: off, $0.05, $0.10, $0.25 or your own amount

The tab opens by itself on the first take, and a small `Forma $0.84 / $2.00` chip above the composer opens it later.

## Safe by default

- The key you create in Forma has a **daily spending limit**. A key without one is refused.
- When the limit or your balance is reached, the agent is told to stop. No card appears and nothing is charged.
- The key stays on your bb server and never reaches the page or the agent.

## Setup

1. In Forma open Account, API keys, and create a key with a daily spending limit. $2 a day is a good start.
2. Paste it into the Forma tab.

Tested with bb 0.49.
