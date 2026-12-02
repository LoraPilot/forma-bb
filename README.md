# Forma for bb

Generate images and video with [Forma](https://forma.cam) from a [bb](https://getbb.app) thread. The agent asks, you see the exact price and approve it in one click, and the result lands in the thread. You always see what you're about to pay and how much of today's limit is left, without leaving the thread.

![Approval card: Flux Schnell, $0.01, "After this: $0.01 of $2.00 today", Decline and Approve](docs/screenshots/approval-card-light.png)

## What it does

- **Approval card.** Every paid job shows its model, prompt, exact price and what the day will read afterwards. Enter approves, Esc declines (bb's own shortcuts, shown on the buttons). Video jobs say they can take a few minutes.
- **Forma tab.** The budget line (`$0.84 of $2.00 today · balance $31.20`), this thread's takes newest first at their real aspect (video plays inline), model, price, status, an "auto-approved" marker, and per take: **Save to project**, **Use as reference** (images) and **Open in Forma**. It opens by itself when a thread gets its first take.
- **Take card in the reply.** The agent shows each result inline, with model and price. Click it to open the tab.
- **Budget chip.** `Forma $0.84 / $2.00` in the row above the composer, on threads that have takes. Click it to open the tab.
- **Auto-approve.** "Approve jobs under $X without asking": off, $0.05, $0.10, $0.25 or custom, up to $1 and never above the key's limit. Auto-approved takes are marked.
- **Limits.** A key always has a spending limit. When it is reached, or the balance is too low, the agent says so and stops; no card, nothing charged.

![The Forma tab with a take, saved path and auto-approve setting, and the take card in the reply](docs/screenshots/take-card-and-tab-light.png)

## Install

```
bb plugin install https://github.com/marospekarik/forma-bb
```

Then open the **Forma** tab in any thread (Ctrl+J, or the sparkle icon) and add your key.

## The key

1. In Forma open **Account → API keys** and create a key with a spending limit per 24 hours. **$2 a day** is a good start; you can change it later.
2. Paste it into the Forma tab (or the plugin's page under Settings → Forma) and press **Save key**.

The plugin checks the key with Forma before it saves it, and refuses a key without a spending limit or one Forma doesn't know.

![Setup: a key without a spending limit is refused with the reason](docs/screenshots/setup-no-limit-light.png)

You can also set it from a terminal: `bb plugin config forma set apiKey <key>`.

## Auto-approve

Off by default. Set it in the Forma tab. Jobs priced under the amount run without a card and show up in the tab marked "auto-approved". Anything above still asks. The key's daily limit always applies.

![Auto-approved take and the auto-approve setting](docs/screenshots/auto-approved-take-light.png)

## Privacy

- The key is stored as a secret setting on your bb server. It never reaches the page or the agent; only the plugin's server code sends it to Forma.
- Previews are cached on your bb server and served locally. Full files (video, or an image you save) are downloaded from Forma only when needed.
- Nothing is sent anywhere except to the Forma address you configured (`https://forma.cam` by default).

## Dark mode

Everything uses bb's theme tokens, so it follows the active theme.

![Approval card and take in dark mode](docs/screenshots/approval-video-dark.png)

## Tested with

bb **0.49** (plugin SDK 0.6.132). `engines.bb` is pinned to `>=0.49 <0.50`; the plugin uses several `experimental_` bb APIs (tab, panel controller, context segment), so each new bb version needs a check before the range is widened.

## Develop

```
npm install
npm test            # server tests
npx tsc -p .        # types
bb plugin build
bb plugin install .   # then: bb plugin reload forma
```

`server.ts` holds the agent tools, the key, limits and saving; `app.tsx` registers the surfaces in `components/forma/`.

## Store listing

The store text is `PLUGIN_OVERVIEW.md` (under 4000 characters, no images, tables or HTML, and it doesn't open with a title). Keep it in step with `bb.description` in `package.json`.

## License

MIT, see [LICENSE](LICENSE).
