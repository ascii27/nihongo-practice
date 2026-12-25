import { useEffect, useState } from "react";
import { CHAT_LIMITS, CHAT_SCENARIOS, type ChatHomeResponse, type ChatSummary } from "@nihongo/shared";
import { fetchChatHome } from "../api-hooks";
import { IconChevron } from "./icons";

export function scenarioTitle(id: string): string {
  return CHAT_SCENARIOS.find((s) => s.id === id)?.title ?? "Chat";
}

// Same local calendar day as now.
export function isToday(iso: string, now: Date = new Date()): boolean {
  const d = new Date(iso);
  return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
}

// A chat finished today that counted as practice.
export function doneToday(recent: ChatSummary[], now: Date = new Date()): ChatSummary | null {
  return recent.find((c) => c.ended_at && isToday(c.ended_at, now)
    && c.learner_message_count >= CHAT_LIMITS.min_learner_messages_for_streak) ?? null;
}

type Props = {
  onOpenSetup: () => void;
  onResume: (chatId: string) => void;
};

// The compact Chat row under Today's scene: start a chat, resume the one in
// progress, or "Done today" once a chat has been finished today.
export function ChatRow({ onOpenSetup, onResume }: Props) {
  const [home, setHome] = useState<ChatHomeResponse | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetchChatHome().then((h) => { if (!cancelled) setHome(h); }).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  if (!home) return null;
  const active = home.active;
  const done = active ? null : doneToday(home.recent);
  const title = active ? `Resume: ${scenarioTitle(active.scenario)}` : done ? "Done today" : "Chat in Japanese";
  const meta = active
    ? `${active.learner_message_count} ${active.learner_message_count === 1 ? "message" : "messages"} so far`
    : done ? `${scenarioTitle(done.scenario)} · chat again any time` : `A short role-play at ${home.jlpt_level}`;

  return (
    <button type="button" className={`today-chat ${done ? "is-done" : ""}`}
            onClick={() => (active ? onResume(active.id) : onOpenSetup())}>
      <span className="today-chat__icon jp" aria-hidden="true">話</span>
      <span className="today-chat__body">
        <span className="today-chat__title">
          {done && <span className="today-scene__check" aria-hidden="true">✓ </span>}{title}
        </span>
        <span className="today-chat__meta">{meta}</span>
      </span>
      <span className="today-lesson__chev"><IconChevron /></span>
    </button>
  );
}
