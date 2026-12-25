import { useEffect, useRef, useState } from "react";
import type { ChatMessage } from "@nihongo/shared";
import { translateChatLine } from "../api-hooks";
import { RubyText } from "./RubyText";

// English for partner lines, fetched on first tap and kept for the session.
export function useLineEnglish(chatId: string) {
  const [english, setEnglish] = useState<Record<number, string>>({});
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [loading, setLoading] = useState<Set<number>>(new Set());
  const [failed, setFailed] = useState<Set<number>>(new Set());

  function toggle(m: ChatMessage) {
    // A failed line stays open; tapping it again retries.
    const was = open.has(m.id) && !failed.has(m.id);
    setOpen((s) => { const n = new Set(s); if (was) n.delete(m.id); else n.add(m.id); return n; });
    if (was || english[m.id] || m.english || loading.has(m.id)) return;
    setLoading((s) => new Set(s).add(m.id));
    setFailed((s) => { const n = new Set(s); n.delete(m.id); return n; });
    translateChatLine(chatId, m.id)
      .then((r) => setEnglish((e) => ({ ...e, [m.id]: r.english })))
      .catch(() => setFailed((s) => new Set(s).add(m.id)))
      .finally(() => setLoading((s) => { const n = new Set(s); n.delete(m.id); return n; }));
  }
  const text = (m: ChatMessage) => english[m.id] ?? m.english;
  return { toggle, open, loading, failed, text };
}

type Props = {
  chatId: string;
  messages: ChatMessage[];
  // Rendered after the learner message with this client_id (send status, Retry).
  statusFor?: { clientId: string; node: React.ReactNode } | null;
};

// The conversation: partner lines on the left (tap for English), the
// learner's on the right.
export function ChatTranscript({ chatId, messages, statusFor }: Props) {
  const en = useLineEnglish(chatId);
  // Bring a line's English into view when it opens (or arrives) below the fold.
  const listRef = useRef<HTMLOListElement>(null);
  const [shown, setShown] = useState<number | null>(null);
  const shownMsg = shown === null ? undefined : messages.find((m) => m.id === shown);
  const shownText = shownMsg ? en.text(shownMsg) : null;
  useEffect(() => {
    if (shown === null) return;
    listRef.current?.querySelector(`[data-en="${shown}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [shown, shownText]);
  return (
    <ol className="chat__lines" aria-label="Conversation" ref={listRef}>
      {messages.map((m) => {
        if (m.role === "learner") {
          return (
            <li key={m.id} className="chat-line chat-line--learner">
              <p className="chat-bubble chat-bubble--learner jp">{m.text}</p>
              {statusFor && m.client_id === statusFor.clientId && statusFor.node}
            </li>
          );
        }
        const isOpen = en.open.has(m.id);
        const english = en.text(m);
        return (
          <li key={m.id} className="chat-line chat-line--partner">
            <button type="button" className={`chat-bubble chat-bubble--partner jp ${isOpen ? "is-open" : ""}`}
                    aria-expanded={isOpen} aria-label={`${m.text}. ${isOpen ? "Hide" : "Show"} English`}
                    onClick={() => { if (!isOpen) setShown(m.id); en.toggle(m); }}>
              <RubyText html={m.text_ruby ?? m.text} />
            </button>
            {isOpen && (
              <p className="chat-line__en" role="status" data-en={m.id}>
                {english ?? (en.loading.has(m.id) ? "Translating…" : en.failed.has(m.id) ? "Couldn't translate. Tap the line to try again." : "…")}
              </p>
            )}
          </li>
        );
      })}
    </ol>
  );
}
