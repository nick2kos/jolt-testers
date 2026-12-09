# Jolt – new-features test bots (2026-12-09)

Two bots exercise the features added on 2026-12-09, **locally** (scratch builds of the real branches, local Postgres, mock Groq + a few real Groq calls). Nothing touches the live app or the production DB.

| Feature | Build tested |
|---|---|
| 1. Groq rate-limit fix (PR #11) | main @ 94b9465 (contains #11 and #10) |
| 2. Email login / reset / limits (PR #10) | main @ 94b9465 |
| 3. Photo calorie estimate (PR #12) | feature/food-photo @ 04932cd (does not contain #10 → username signup) |

* **Bot A «Αναστασία»** (`bot-a.js`): careful new user – email signup, normal-pace coach chat, real Groq conversation, forgot password → reset, wrong-password lockout, logout-all.
* **Bot B «Μάκης»** (`bot-b.js`): impatient legacy-username user – add email, double-taps, lunch-rush bursts, limit abuse (reset/login/signup per-IP & per-account), log hygiene, no-mail-provider server, plus `race.js` / `race-photo.js` (concurrency).
* `photo-bots.js` + `photo.js`: the photo scenarios for both personas (mock vision for caps/failures, 1 real image each).
* `report.js`: builds `SUMMARY.md`, `scores.json`, `findings-bot-*.json` (same format as earlier runs: score + issues with severity).

Run: `node run.js` (features 1+2; `NOREAL=1` replays the real-Groq answers recorded in `run1-prerelease-merge/`), `PHOTO_ONLY=1 PHOTO_SRC=<photo build dir> node run.js`, `node race.js`, `node race-photo.js`, `node report.js`.
Needs: local Postgres on :55440 (schema + db/*.sql migrations), `GROQ_API_KEY` in the environment for the real calls (never logged). Scores are API/flow-level, not visual UI.
