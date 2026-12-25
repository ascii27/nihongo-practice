import type { PoolClient } from "pg";
import { pool } from "../db/pool.js";
import {
  CHAT_SCENARIOS, ChatScenarioId, JlptLevel, type ChatAnalysis, type ChatMessage, type ChatSummary,
} from "@nihongo/shared";
import {
  computeCost, generateChatHint, generateChatTranslation, generatePartnerReply, judgeChat,
  type ChatBrief, type ChatTargets, type ChatTurn, type Usage,
} from "@nihongo/gen";

// Live chat: the pieces chat.ts (the conversation) and chat-analysis.ts (the
// judge's read of a finished chat) share — rows, loaders, the model calls
// and the transaction helper.

// The model calls, behind one object so tests can stand in for them.
export const chatAi = {
  reply: generatePartnerReply,
  hint: generateChatHint,
  translate: generateChatTranslation,
  judge: judgeChat,
};

export type ChatError = { ok: false; status: number; code: string; error: string; [k: string]: unknown };
export type Result<T> = ({ ok: true } & T) | ChatError;

export const err = (status: number, code: string, error: string, extra: Record<string, unknown> = {}): ChatError =>
  ({ ok: false, status, code, error, ...extra });

export type ChatRow = {
  id: string;
  scenario: string;
  jlpt_level: string;
  status: "active" | "ended";
  targets: ChatTargets;
  started_at: Date;
  ended_at: Date | null;
  learner_message_count: number;
  analysis_status: "running" | "done" | "failed" | null;
  analysis_started_at: Date | null;
  analysis: StoredAnalysis | null;
};

// chats.analysis once the judge's result is in.
export type StoredAnalysis = Omit<ChatAnalysis, "status">;

export type MessageRow = {
  id: string;            // bigserial comes back as a string
  position: number;
  role: "learner" | "partner";
  text: string;
  text_ruby: string | null;
  english: string | null;
  client_id: string | null;
  created_at: Date;
};

export type Db = Pick<PoolClient, "query">;

// In-flight model work, keyed by what it produces. A second request for the
// same key waits for the first instead of paying for another call.
const inflight = new Map<string, Promise<unknown>>();
export function once<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const running = inflight.get(key) as Promise<T> | undefined;
  if (running) return running;
  const p = fn().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

// Never logs the error's message: a parse error can quote the model's output,
// which can echo the learner's words.
export function logFailure(what: string, chatId: string, e: unknown): void {
  const name = e instanceof Error ? e.name : typeof e;
  const status = (e as { status?: unknown } | null)?.status;
  console.error(`chat ${what} failed`, { chat_id: chatId, error: name, ...(typeof status === "number" ? { status } : {}) });
}

export const CHAT_COLS = `c.id, c.scenario, c.jlpt_level, c.status, c.targets, c.started_at, c.ended_at,
  c.analysis_status, c.analysis_started_at, c.analysis,
  (SELECT count(*)::int FROM chat_messages m WHERE m.chat_id = c.id AND m.role = 'learner') AS learner_message_count`;

export function scenarioOf(id: string) {
  const s = CHAT_SCENARIOS.find((x) => x.id === id);
  if (!s) throw new Error(`unknown chat scenario ${id}`);
  return s;
}

export function briefOf(c: ChatRow): ChatBrief {
  const s = scenarioOf(c.scenario);
  return {
    scenario: { title: s.title, description: s.description, partner: s.partner },
    jlpt_level: c.jlpt_level,
    targets: c.targets,
  };
}

export function toSummary(c: ChatRow): ChatSummary {
  return {
    id: c.id,
    scenario: ChatScenarioId.parse(c.scenario),
    jlpt_level: JlptLevel.parse(c.jlpt_level),
    status: c.status,
    learner_message_count: c.learner_message_count,
    started_at: c.started_at.toISOString(),
    ended_at: c.ended_at?.toISOString() ?? null,
  };
}

export function toMessage(m: MessageRow): ChatMessage {
  return {
    id: Number(m.id), position: m.position, role: m.role, text: m.text,
    text_ruby: m.text_ruby, english: m.english, client_id: m.client_id ?? null, created_at: m.created_at.toISOString(),
  };
}

export const turnsOf = (ms: MessageRow[]): ChatTurn[] => ms.map((m) => ({ role: m.role, text: m.text }));

export async function loadChat(id: string, db: Db = pool, lock = false): Promise<ChatRow | null> {
  const r = await db.query<ChatRow>(
    `SELECT ${CHAT_COLS} FROM chats c WHERE c.id = $1${lock ? " FOR UPDATE" : ""}`, [id],
  );
  return r.rows[0] ?? null;
}

export async function loadMessages(chatId: string, db: Db = pool): Promise<MessageRow[]> {
  const r = await db.query<MessageRow>(
    `SELECT id, position, role, text, text_ruby, english, client_id, created_at
       FROM chat_messages WHERE chat_id = $1 ORDER BY position`,
    [chatId],
  );
  return r.rows;
}

export async function addUsage(chatId: string, usage: Usage, db: Db = pool): Promise<void> {
  if (usage.input_tokens === 0 && usage.output_tokens === 0) return;
  await db.query(
    `UPDATE chats SET input_tokens = input_tokens + $2, output_tokens = output_tokens + $3,
                      cost_usd = cost_usd + $4
      WHERE id = $1`,
    [chatId, usage.input_tokens, usage.output_tokens, computeCost(usage)],
  );
}

export function usageOf(e: unknown): Usage {
  const u = (e as { usage?: Usage } | null)?.usage;
  return u && typeof u.input_tokens === "number" ? u : { input_tokens: 0, output_tokens: 0 };
}

export async function withTx<T>(fn: (db: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const out = await fn(client);
    await client.query("COMMIT");
    return out;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

