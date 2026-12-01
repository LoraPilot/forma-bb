---
name: forma
description: Generate images and video with Forma from a bb thread; every paid job shows its exact price and waits for the person's approval.
---

# Forma

1. `forma_models` lists models with a typical price. Pick a cheap one for drafts.
2. `forma_generate` quotes, asks the person to approve the exact price in the thread, then runs the job. A declined job costs nothing: do not retry it.
3. Show each result with `::forma-take{job="<jobId>"}` on its own line.
