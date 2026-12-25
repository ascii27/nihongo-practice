import { pool } from "../db/pool.js";
import { CHAT_LIMITS, type ChatMistakeKind } from "@nihongo/shared";
import type { ChatCardTarget, ChatMistakeTarget, ChatTargets } from "@nihongo/gen";
import { PRIORITY_TAG } from "./scene-select.js";

// What a live chat is built around (ASC-224), fixed when it starts:
//
// - up to 8 vocab cards: about 5 due ones, then other studied cards, Coto
//   Academy tagged cards first within each group;
// - up to 2 grammar cards, due first;
// - up to 2 recurring mistakes: mistake kinds that came up at least twice in
//   chats over the last 30 days, most frequent first.
//
// "Studied" means the card has review history and isn't suspended. Cards
// targeted by any of the last 3 chats are skipped unless there aren't enough
// other cards to fill the slots. With nothing studied, a chat simply has no
// targets.

export const RECENT_CHATS = 3;
export const MISTAKE_LOOKBACK_DAYS = 30;
export const MISTAKE_MIN_COUNT = 2;

export type CardCandidate = ChatCardTarget & {
  due: boolean;
  tagged: boolean;   // carries the Coto Academy tag
  recent: boolean;   // targeted by one of the last RECENT_CHATS chats
};

export type MistakeRow = {
  kind: ChatMistakeKind;
  original: string;
  correction: string;
  explanation: string;
  created_at: Date;
};

function shuffle<T>(xs: T[], rng: () => number): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

// Tagged first, random within each group.
function ordered(cs: CardCandidate[], rng: () => number): CardCandidate[] {
  return shuffle(cs, rng).sort((a, b) => Number(b.tagged) - Number(a.tagged));
}

// Picks up to `max` cards, `dueTarget` of them due when possible. Fresh cards
// fill every slot they can before any recent card is considered.
export function pickCards(
  candidates: CardCandidate[], max: number, dueTarget: number, rng: () => number = Math.random,
): CardCandidate[] {
  const picked: CardCandidate[] = [];
  const take = (from: CardCandidate[], n: number) => {
    for (const c of from) {
      if (picked.length >= max || n <= 0) break;
      if (picked.includes(c)) continue;
      picked.push(c);
      n--;
    }
  };
  for (const recent of [false, true]) {
    const group = candidates.filter((c) => c.recent === recent);
    const due = ordered(group.filter((c) => c.due), rng);
    const notDue = ordered(group.filter((c) => !c.due), rng);
    const dueLeft = Math.max(0, dueTarget - picked.filter((c) => c.due).length);
    take(due, dueLeft);
    take(notDue, max - picked.length);
    take(due, max - picked.length);   // not enough others: more due cards
  }
  return picked;
}

// Groups mistakes by kind; a kind recurs when it came up MISTAKE_MIN_COUNT+
// times. Each carries its latest example.
export function pickRecurringMistakes(rows: MistakeRow[], max: number = CHAT_LIMITS.max_mistake_targets): ChatMistakeTarget[] {
  const byKind = new Map<ChatMistakeKind, { count: number; latest: MistakeRow }>();
  for (const r of rows) {
    const g = byKind.get(r.kind);
    if (!g) byKind.set(r.kind, { count: 1, latest: r });
    else {
      g.count++;
      if (r.created_at > g.latest.created_at) g.latest = r;
    }
  }
  return [...byKind.entries()]
    .filter(([, g]) => g.count >= MISTAKE_MIN_COUNT)
    .sort(([, a], [, b]) => b.count - a.count || b.latest.created_at.getTime() - a.latest.created_at.getTime())
    .slice(0, max)
    .map(([kind, g]) => ({
      kind, count: g.count,
      original: g.latest.original, correction: g.latest.correction, explanation: g.latest.explanation,
    }));
}

export function selectChatTargets(
  cards: CardCandidate[], mistakes: MistakeRow[], rng: () => number = Math.random,
): ChatTargets {
  const strip = ({ due: _d, tagged: _t, recent: _r, ...c }: CardCandidate): ChatCardTarget => c;
  const vocab = pickCards(cards.filter((c) => c.skill === "vocab"),
    CHAT_LIMITS.max_vocab_targets, CHAT_LIMITS.due_vocab_targets, rng);
  const grammar = pickCards(cards.filter((c) => c.skill === "grammar"),
    CHAT_LIMITS.max_grammar_targets, CHAT_LIMITS.max_grammar_targets, rng);
  return {
    cards: [...vocab, ...grammar].map(strip),
    mistakes: pickRecurringMistakes(mistakes),
  };
}

type Db = Pick<typeof pool, "query">;

export async function loadCardCandidates(now: Date, db: Db = pool): Promise<CardCandidate[]> {
  const r = await db.query<CardCandidate>(
    `WITH recent_chats AS (
       SELECT id FROM chats ORDER BY started_at DESC LIMIT $3
     )
     SELECT i.id AS item_id,
            i.skill,
            CASE WHEN i.skill = 'vocab' THEN i.prompt->>'target' ELSE i.prompt->>'pattern' END AS word,
            CASE WHEN i.skill = 'vocab' THEN coalesce(i.answer->>'reading', '') ELSE '' END AS reading,
            left(CASE WHEN i.skill = 'vocab' THEN coalesce(i.answer->>'meaning', '')
                      ELSE coalesce(i.answer->>'explanation', '') END, 200) AS meaning,
            rs.next_review_at <= $1 AS due,
            EXISTS (
              SELECT 1 FROM item_tags it JOIN tags t ON t.id = it.tag_id
               WHERE it.item_id = i.id AND lower(btrim(t.name)) = $2
            ) AS tagged,
            EXISTS (
              SELECT 1 FROM chat_card_results ccr
               WHERE ccr.item_id = i.id AND ccr.chat_id IN (SELECT id FROM recent_chats)
            ) AS recent
       FROM items i JOIN review_state rs ON rs.item_id = i.id
      WHERE i.skill IN ('vocab', 'grammar')
        AND rs.suspended = false
        AND rs.total_reviews > 0
        AND coalesce(btrim(CASE WHEN i.skill = 'vocab' THEN i.prompt->>'target' ELSE i.prompt->>'pattern' END), '') <> ''`,
    [now, PRIORITY_TAG, RECENT_CHATS],
  );
  return r.rows;
}

export async function loadRecentMistakes(now: Date, db: Db = pool): Promise<MistakeRow[]> {
  const r = await db.query<MistakeRow>(
    `SELECT m.kind, m.original, m.correction, m.explanation, m.created_at
       FROM chat_mistakes m
      WHERE m.created_at >= $1::timestamptz - make_interval(days => $2)`,
    [now, MISTAKE_LOOKBACK_DAYS],
  );
  return r.rows;
}

export async function chooseChatTargets(now: Date = new Date(), db: Db = pool): Promise<ChatTargets> {
  const [cards, mistakes] = await Promise.all([loadCardCandidates(now, db), loadRecentMistakes(now, db)]);
  return selectChatTargets(cards, mistakes);
}
