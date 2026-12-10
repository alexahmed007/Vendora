# HANDOVER PACKAGE — Reseller Bot (prepared 2026-11-29)

Purpose: let a brand-new AI conversation continue the project exactly where this one stopped, without the old conversation.

## Contents
| File | What it is |
|---|---|
| NEW_CHAT_CONTINUATION_PROMPT.md | The prompt to paste into the new chat (with attachment instructions) |
| CURRENT_PROJECT_STATUS.md | One-page checkpoint: where we stopped, what is verified, the exact next task |
| MASTER_PROJECT_HANDOVER.md | Vision, full stage-by-stage history, current position, accuracy audit |
| ARCHITECTURE.md | Stack, process model, file map, data model, flows, UI system, commands, env vars, deployment, testing |
| DEVELOPMENT_DECISIONS.md | Decisions (user vs assistant), corrections, "do not repeat" list, conventions |
| KNOWN_ISSUES.md | Open defects, quirks, unverified areas, technical debt, risks, questions for the user |
| DEVELOPMENT_ROADMAP.md | Remaining stages in detail (Stage 6 approved; 7–9 proposals), pilot, backlog |
| MASTER_TODO.md | Every outstanding task, grouped |
| NEXT_STAGE_IMPLEMENTATION_GUIDE.md | Step-by-step plan and test scenarios to finish Stage 6 |

## Code snapshots (separate ZIPs, NOT inside this package)
- `reseller-core-stage6.zip` — LATEST release (v0.3.0, Stage 6 complete, 119 checks; contains a copy of these docs under `docs/handover/`). Supersedes `reseller-core-stage6-wip.zip`.
- `reseller-core-deploykit.zip` — last fully verified release (v0.2.0, 88 checks passing).
- Earlier stage zips (stage1 … stage5.2) were delivered during the conversation and are superseded.

## How to start the new chat
1. New conversation. 2. Attach HANDOVER_PACKAGE.zip + reseller-core-stage6-wip.zip (+ deploykit zip). 3. Paste the prompt from NEW_CHAT_CONTINUATION_PROMPT.md. 4. The new AI must audit first and report discrepancies before changing anything.

## Status update 2026-12-07
Stage 6 is finished and released as 0.3.0 (119 fake-socket checks green; five real bugs fixed, listed in CURRENT_PROJECT_STATUS.md). The three lines below describe the earlier 2026-11-29 state and are kept for history.

## Honest status in three lines
- Verified (fake WhatsApp only): stages 1–5.2 and the Deploy Kit, 88 automated checks; the working tree still passes them.
- In progress: Stage 6 (orders, stock, reports, broadcast, price bands): code written and compiling, tests partly written (one wrong test expectation blocks the rest).
- Real-world proof so far is limited to the user's own report: pairing works, Render + MongoDB deployment running with one paired customer.
