# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A single-user Japanese study app: it generates its own drill cards with Claude, paints
furigana over the kanji, and serves them back on a Leitner spaced-repetition schedule.
One learner, one passcode, no user table. `README.md` covers the product; this file covers
how to work in the code.

Work is tracked in the Linear project **Nihongo Practice** (team `ASC`):
<https://linear.app/ascii27/project/nihongo-practice-d737420b4246/overview>

## Commands

TypeScript monorepo on npm workspaces, Node ≥ 24, ESM everywhere. Run everything from the
repo root; the workspaces are `shared`, `gen`, `server`, `client`, `e2e`, `seed`.

```bash
npm run db:up            # docker compose up -d postgres  (local dev DB)
npm run db:migrate       # node-pg-migrate, up to latest
npm run dev              # server :3001 + client :5173
npm run dev:e2e          # same, with NIHONGO_FAKE_AI=1 (no real Claude calls)

npm run build            # shared → server → client (server/shared "build" is tsc --noEmit)
npm test                 # vitest across shared, gen, seed, server
npm run lint             # oxlint, all workspaces (CI blocks on it)
npm run typecheck        # tsc, all workspaces
npm run e2e              # Playwright (needs a running app + DATABASE_URL)
```

Server tests hit a **real Postgres** — they truncate and re-seed per test via
`server/src/db/reset.ts`. They need `DATABASE_URL` and `PASSCODE` in the environment:

```bash
# whole server suite
DATABASE_URL=postgres://nihongo:nihongo@localhost:5432/nihongo PASSCODE=test \
  npm --workspace server test

# one file
DATABASE_URL=postgres://nihongo:nihongo@localhost:5432/nihongo PASSCODE=test \
  npx vitest run src/routes/queue.test.ts        # cwd: server/

# one test by name
... npx vitest run src/routes/queue.test.ts -t "respects the daily budget"
```

`gen`, `shared`, and `seed` tests are pure and need no database.

E2E specs need the app already listening and `DATABASE_URL` set (fixtures are loaded by
shelling out to `psql`), plus `E2E_BASE_URL` and `E2E_PASSCODE`:

```bash
DATABASE_URL=postgres://nihongo:nihongo@localhost:5432/nihongo \
E2E_BASE_URL=http://localhost:3001 E2E_PASSCODE=test npm run e2e
npx playwright test tests/kanji.spec.ts          # cwd: e2e/
```

Playwright runs **single-worker on purpose** — every spec shares one Postgres and loads a
fixture in `beforeEach`, so parallel workers race on DB state. The only project is
`iphone-14`; this app is designed phone-first.

## Architecture

```
shared/   Zod schemas — the client/server contract (src/types.ts)
gen/      Anthropic SDK calls, prompts, response parsing, furigana, token pricing
server/   Express API + Postgres; serves the built client in production
client/   React + Vite SPA, no router (App.tsx is a state machine over routes)
seed/     XML → cards importers (vocab deck, kanji dataset)
e2e/      Playwright specs + SQL fixtures
db/       SQL migrations (node-pg-migrate) and reference-data seeds
```

**`shared/src/types.ts` is the source of truth.** Every request and response body is a Zod
schema exported from there, imported by both sides. Adding or changing an endpoint starts
in `shared`, not in a route handler — that is what keeps client and server from drifting.

**Server layering.** `routes/*` parse with the shared Zod schema, then delegate; all real
logic lives in `services/*`, which is where the tests aim. Routes are mounted in
`server/src/index.ts` under `/api`, behind `passcodeMiddleware` — a single `X-Passcode`
header is the entire auth model. `/healthz` and `/audio` sit outside it, and so
does `/api/eva/*`: the read-only feed hermes polls, behind its own Bearer
`NIHONGO_EVA_API_KEY` (503 when unset) — see `docs/eva-feed.md`. Both credentials are
behind a per-IP failed-attempt lockout (`middleware/attempt-limiter.ts`), and the
VM's exe.dev share is public, so these are the only locks. In
`NODE_ENV=production` the same Express process also serves `client/dist` and falls through
to `index.html` for non-`/api` paths, so prod is one origin and one port.

**The review loop.** `services/leitner.ts` is a pure function from
`(previous state, got_it | missed, now)` to the next state: five boxes on 1/3/7/14/30-day
intervals, a miss resets to box 1, and a brand-new card's first showing is exposure (box
stays 1) rather than a real grade. `services/session-plan.ts` is the pure arithmetic for
how big a session is and how many new cards it may introduce; **both `buildQueue` and the
dashboard call it** so the number on the hero can't promise cards the session then
refuses. A session can take an optional **focus** — one skill and/or one tag, parsed and
turned into SQL once in `services/focus.ts` so the queue, the dashboard and Library filter
identically; a focus narrows which cards are dealt, never how many the day allows. New
cards are introduced tagged-first. When a focus has nothing to deal, the hero offers a
**drill** (`/api/queue?mode=drill`): every card in the focus, graded with
`mode: "drill"`, which logs the review (`free_practice = true`, outside the daily target)
but never touches `review_state`.

**Tags** (`tags` + `item_tags`, formerly study lists) label ordinary items, e.g. "Coto
Academy"; they're managed in the Library tab. `items.tags text[]` is different: internal
`lesson:<uuid>` labels, never shown — the learner-facing tags travel as `user_tags`.

**Generation.** `gen/src/prompt.ts` builds per-skill prompts, `generate.ts` calls the model
(`MODEL` is pinned in `gen/src/pricing.ts`) and `parse.ts` validates the response.
`NIHONGO_FAKE_AI=1` short-circuits every call in `gen` to a deterministic stub — that is
how CI, e2e, and offline dev run. Generated Japanese goes through the kuromoji tokenizer in
`furigana.ts` to get `<ruby>` markup, and is sanitized in `shared/src/sanitize.ts` before it
reaches the database.

**Daily Scene** (`services/scene.ts`, `scene-select.ts`, `gen/src/scene.ts`): one short
real-life scene per local day, written by Claude around 4–6 vocab words at box 3+
(`GET /api/scene/today` generates on first request and answers `preparing` meanwhile).
The model's JSON is the shared `SceneGenOutput` schema; `validateScene` checks every target
word is in the text (inflection-aware, via kuromoji base forms) before anything is stored.
A scene **never touches `review_state`**: results go to `scene_attempts.word_results`, and a
finished scene counts toward the streak (`streak.ts` unions it with `reviews`).

**Live chat** (`services/chat.ts`, `chat-targets.ts`, `gen/src/chat.ts`, `chat-judge.ts`):
a role-play with Claude in a fixed scenario, capped at Settings → My level. When it starts,
`chat-targets.ts` fixes the brief on `chats.targets` (up to 8 vocab, 2 grammar cards, 2
recurring mistakes; cards from the last 3 chats skipped when possible). The learner's message
is committed before the partner is asked, and a reply is stored only if the chat is still
active and nothing came after it, so retries never duplicate and late replies are dropped.
The judge reads the whole transcript once at the end; every verdict must quote a learner
message (width/spacing-insensitive) or it is dropped. Model calls go through the `chatAi`
object so tests can stub them. The client (ASC-226) is `screens/ChatScreen.tsx` (setup →
`ChatConversation` → `ChatAnalysis`) plus Today's `components/ChatRow.tsx`; learner messages
carry their `client_id` so Retry, even after a reload, resends the same message. Enter never
sends while an IME is composing (kanji conversion). e2e fixtures `seed-chat`/`seed-chat-long`
hold an analysed chat; any new fixture must TRUNCATE `chats` too, or a finished chat leaks
into the streak.

**Chat analysis** (`services/chat-analysis.ts`, `chat-study.ts`): End starts the judge in
the background (an empty chat is discarded instead); `POST /api/chat/:id/analyze` retries a
failed run, or one stuck for 5 minutes. Each run claims a fresh `chats.analysis_attempt`,
and everything it writes — card moves, the review rows they log, mistakes, study areas,
the saved analysis — commits in one transaction under the chat's row lock, only if that
attempt still owns the run. Used-while-due promotes a card, misused makes it due (same
box), copied-from-a-hint or unclear does nothing; a chat never touches `total_reviews` /
`total_missed`, and its review rows (`chat_id`, `free_practice = true`) stay out of the
daily target, stats and the Eva feed. Study areas are catalog grammar points from 2+
mistakes in 30 days with no grammar card yet; cards made from a chat are tagged "From chat".

**Eva feed.** The app pushes nothing out. Hermes (the Eva agent) polls
`GET /api/eva/changes` every 15 minutes; `services/eva-feed.ts` builds it from scheduled
`reviews` rows (`review_logged`) and `eva_events` rows (`milestone`, written inside the
review's transaction). Changing an event's `data` shape is a contract change with hermes'
`eva-intake` skill — update `docs/eva-feed.md`, which documents the kinds and fields. The
feed is read-only: anything writing back into this app goes through its passcode API.

**Migrations** are raw `.sql` in `db/migrations/`, named `<epoch-ms>_<slug>.sql`, applied by
`node-pg-migrate` via `server/src/db/migrate.ts`. New migration = new file with a larger
timestamp; never edit an applied one. If you add a table that holds per-learner state, add
it to the `TRUNCATE` list in `server/src/db/reset.ts` or tests will leak state between cases.

**Client.** No router — `App.tsx` switches on a `Route` union and passes callbacks down.
Screens live in `screens/`, card renderers (one per answer shape) in `components/`. Styling
is plain CSS with design tokens; `client/src/styles/README.md` documents the "Ink & Stone"
system and its constraints (no hard-coded colors, ruby line-height is load-bearing, 44px
touch targets, safe-area insets are applied once on `body`).

Design docs and implementation plans for past phases are in `docs/superpowers/`.

## Live chat

How the chat is built is under **Live chat** and **Chat analysis** in Architecture above;
this is how to work on it.

- **Everything offline runs on the fakes.** With `NIHONGO_FAKE_AI=1` the partner always
  opens with いらっしゃいませ。今日は何にしますか。 and answers the same line, the hint and
  translation are fixed, and the judge marks a card used when its word appears in a learner
  message and corrects nothing. Server tests stub `chatAi` instead.
- **Judge and partner prompts are tuned against real Claude, not unit tests.**
  `gen/src/eval/chat-samples.ts` holds ten short sample chats (correct use, wrong particle,
  wrong word, a mistake fixed later, kana for a kanji word, a typo, casual style, English
  mixed in, a phrase copied from the partner, correct grammar above the level) with the
  verdicts the judge must reach. The hard rule: a learner line that isn't expected to be
  corrected must get no correction, so correct Japanese is never called a mistake.
  `npm run eval:chat` runs them and two scripted chats (N5, N3) through the partner, a hint,
  a translation and the judge, printing every partner line and what each call costs. It
  **spends API credit** (about $0.30 a run; needs `ANTHROPIC_API_KEY`): ask the owner before
  running it. `NIHONGO_FAKE_AI=1 npm run eval:chat` is a free dry run of the plumbing.
  After changing a chat prompt, rerun it and read the partner lines for language above the
  level. Results of the last tuning run are in `docs/chat-eval.md`.
- **Never run a test chat on production.** Starting or ending a chat on the live app moves
  real cards. Check chat changes locally on the fakes (or with a real key on a local
  database), then let the owner try it live.
- **Journeys.** J6 (a long chat in progress, the keyboard) and J7 (Today → a scene → End →
  the analysis → done today) in `e2e/tests/journeys/chat.spec.ts`; the screens' behaviour is
  in `e2e/tests/chat.spec.ts`.

## Deploy to exe.dev and live testing

The app runs on the exe.dev VM **spruce-cedar.exe.xyz** (nginx → PM2 → Express on :3001,
local Postgres 16, app dir `/home/exedev/nihongo-practice`, env in `.env` on the VM). The
production passcode is not in this repo — it is in the session memory for this project and
in the VM's `.env`.

```bash
bash scripts/deploy.sh    # pushes the current branch, then on the VM:
                          # checkout + reset --hard, npm ci, build client, typecheck
                          # server, run migrations, pm2 startOrReload, wait for healthz
```

`deploy.sh` deploys **whatever branch is checked out**, and it migrates the production
database. That is intentional: feature branches are validated live on the VM.

**The workflow for a feature branch is: finish the work → `bash scripts/deploy.sh` →
stop and let the owner test it live on <https://spruce-cedar.exe.xyz> → only then open the
PR.** The owner wants changes validated against the real deployed app and real review data
rather than a throwaway local database. (In Agent Works the harness opens a draft PR before the
deploy stage; that's fine, it stays a draft until the owner has tested it live.)

**Deploying is your job, not the owner's.** At the deploy stage (in Agent Works, when your
branch gets the repo's deploy slot), deploy your branch yourself and confirm it landed. Never
offer to deploy, ask whether to, or ask the owner to run it.

**Which changes need it:**

- **Deploy:** anything that runs on the VM: `client/`, `server/`, `shared/`, `db/`, `seed/`,
  `package.json`, `package-lock.json`, `ecosystem.config.cjs`.
- **No deploy:** changes only to `docs/`, `e2e/`, `gen/`, `README.md`, `CLAUDE.md`, or tests.

**Steps**, from your worktree: run the checks in "Commands" above, then

```bash
bash scripts/deploy.sh
```

It deploys the checked-out branch: it pushes it (a no-op once the harness has pushed), then on the
VM checks it out, builds, migrates the production database and reloads PM2. It needs SSH to
`spruce-cedar.exe.xyz`. It ends with `==> Deploy complete: https://spruce-cedar.exe.xyz`; a
non-zero exit is a failed deploy.

**Confirm it landed:**

```bash
curl -fsS https://spruce-cedar.exe.xyz/healthz
ssh spruce-cedar.exe.xyz git -C /home/exedev/nihongo-practice rev-parse HEAD
git rev-parse HEAD
```

The health check must pass and the VM's HEAD must equal yours. Then check the change itself on
the live app where you can, and report the URL the owner should open for it.

## UI validation

**Validate UI changes by driving Playwright — never by reasoning about the markup or
calling it done because the unit tests pass.** Two levels:

- **Ad-hoc checks** while iterating: the Playwright MCP browser tools
  (`mcp__plugin_playwright_playwright__browser_navigate`, `_snapshot`, `_click`, `_type`,
  `_take_screenshot`, `_console_messages`, `_resize`). Resize to a phone viewport before
  judging layout — the design targets iPhone-sized screens, and `browser_console_messages`
  catches the React errors a screenshot hides.
- **Regressions worth keeping**: add or extend a spec in `e2e/tests/`. Reuse `helpers.ts`
  (`login`, `practiceSkill`, `generateViaSettings`, the `POST_GRADE` selector) and load the
  narrowest fixture that fits from `e2e/tests/fixtures/` rather than depending on whatever
  is in the database.

Prefer role- and label-based locators as the existing specs do; a handful of stable class
hooks (`.skill-card--<skill>`, `.practice-bar__count`) exist where roles aren't enough.

## Conventions

- ESM only: relative imports inside `server/` carry the `.js` extension even though the
  sources are `.ts`.
- Cross-workspace imports go through the package name (`@nihongo/shared`, `@nihongo/gen`),
  never a relative path across workspace boundaries.
- `server/src/env.ts` parses the environment through Zod at import time — add new server
  config there so a missing variable fails loudly at boot instead of at first use.
- `SubmitReviewRequest.reviewed_at` is **client-supplied** (ISO), not `now()` on the server,
  and per-day figures (streak, daily target, stats) are computed in a caller-supplied IANA
  zone via `services/tz.ts` — so the learner's local day is the unit, not UTC.
