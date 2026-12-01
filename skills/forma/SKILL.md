---
name: forma
description: Generate images and video with Forma from a bb thread; every paid job shows its exact price and waits for the person's approval, under a daily spending limit.
---

# Forma

Forma makes images, video and audio. Every paid job is approved by the person in the thread at its exact price, and the key has a daily limit. You never pay by your own decision.

## Flow

1. **Models.** `forma_models` lists models with a typical price. Pick a cheap one for drafts, a better one for the final.
2. **Generate.** `forma_generate` quotes the exact price and asks the person to approve it (a card replaces the composer). After a "waiting for approval" notice, end your turn without any text. When the result arrives, reply with its `::forma-take{job="…"}` line on its own line and at most one sentence. The line shows the take in the thread.
3. **Video is slow.** Generation may take minutes; the result arrives when it is done. If it says "still running", use `forma_job` later, never start a second job.
4. **Save.** When the project should keep the file, `forma_save` writes it into the project (default `assets/forma/<prompt>-<job>.<ext>`). It won't overwrite a file unless asked. Only save what the person wants kept.
5. **Reuse.** A finished job can be a reference input as `asset:<jobId>`.

## Refusals: stop, don't retry

- **Declined**: nothing was charged. Don't retry unless the person asks.
- **SPEND_LIMIT_REACHED** (the key's daily limit) and **INSUFFICIENT_BALANCE**: tell the person in one sentence. They can raise the limit or add funds in Forma. Don't try other models to get around it.
- **UNKNOWN_OUTCOME**: Forma couldn't confirm the job and the balance stays reserved. Never retry or start a new job; the person contacts Forma support with the job id.
- A failed job charges nothing; retry only if the person asks.
- A missing key: tell the person to add it in the Forma tab.
