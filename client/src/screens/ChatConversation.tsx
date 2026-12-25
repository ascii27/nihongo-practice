import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { CHAT_LIMITS, type ChatHintSuggestion, type ChatView } from "@nihongo/shared";
import { endChat, fetchChat, fetchChatHint, sendChatMessage } from "../api-hooks";
import { ApiError } from "../api";
import { ChatTranscript } from "../components/ChatTranscript";
import { RubyText } from "../components/RubyText";
import { IconClose } from "../components/icons";
import { scenarioTitle } from "../components/ChatRow";

type Props = {
  chatId: string;
  onClose: () => void;               // ✕: the chat stays active, for later (to setup)
  onEnded: (chatId: string) => void; // End: on to the analysis
  onDiscarded: () => void;           // End with nothing said: back to setup
};

// A message on its way, or one whose reply failed. The client_id is kept so
// Retry resends the same message, which the server never stores twice.
type Pending = { clientId: string; text: string; state: "sending" | "failed"; error?: string };

// The visible area above the on-screen keyboard. iOS (and Android Chrome by
// default) keeps the layout viewport full height when the keyboard opens and
// only shrinks the visual viewport, so a bottom-docked composer would sit
// under the keyboard. While it is open, pin the screen to the visual viewport.
function useKeyboardViewport(): { top: number; height: number } | null {
  const [box, setBox] = useState<{ top: number; height: number } | null>(null);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => {
      const covered = window.innerHeight - vv.height;
      setBox(covered > 80 ? { top: Math.round(vv.offsetTop), height: Math.round(vv.height) } : null);
    };
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => { vv.removeEventListener("resize", update); vv.removeEventListener("scroll", update); };
  }, []);
  return box;
}

export function ChatConversation({ chatId, onClose, onEnded, onDiscarded }: Props) {
  const [view, setView] = useState<ChatView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [furigana, setFurigana] = useState(false);
  const [hint, setHint] = useState<{ state: "loading" } | { state: "error" } | { state: "ready"; suggestions: ChatHintSuggestion[] } | null>(null);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [ending, setEnding] = useState(false);
  const [endError, setEndError] = useState<string | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  const composedAt = useRef(0);
  const kb = useKeyboardViewport();

  const load = useCallback(async () => {
    try {
      const { chat } = await fetchChat(chatId);
      if (chat.chat.status === "ended") { onEnded(chatId); return; }
      setView(chat);
      // A message whose reply failed earlier (maybe before a reload): offer
      // Retry on it, with the client_id it was first sent with.
      const last = chat.messages[chat.messages.length - 1];
      if (chat.awaiting_reply && last?.client_id) {
        setPending((p) => p ?? { clientId: last.client_id!, text: last.text, state: "failed", error: "No reply yet." });
      }
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "load failed");
    }
  }, [chatId, onEnded]);
  useEffect(() => { void load(); }, [load]);

  // Keep the newest line in view: on new messages, a send, and when the
  // keyboard opens.
  const count = view?.messages.length ?? 0;
  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [count, pending?.state, kb?.height, hint?.state]);

  if (loadError) {
    return (
      <main className="screen screen--centered">
        <p role="alert">Couldn't load the chat: {loadError}</p>
        <button type="button" className="cta cta--primary" onClick={onClose}>Back</button>
      </main>
    );
  }
  if (!view) return <main className="screen screen--centered">Loading…</main>;

  const left = view.learner_messages_left;
  const busy = pending?.state === "sending";
  const atLimit = left === 0 && !pending;

  async function send(text: string, clientId: string) {
    setPending({ clientId, text, state: "sending" });
    try {
      const r = await sendChatMessage(chatId, text, clientId);
      setView((v) => v && ({
        ...v,
        chat: r.chat,
        messages: [...v.messages.filter((m) => m.id !== r.learner.id && m.id !== r.reply.id), r.learner, r.reply],
        awaiting_reply: false,
        learner_messages_left: Math.max(0, CHAT_LIMITS.max_learner_messages - r.chat.learner_message_count),
      }));
      setPending(null);
      setHint(null);
    } catch (e) {
      const code = e instanceof ApiError ? e.code : null;
      if (code === "CHAT_ENDED") { onEnded(chatId); return; }
      if (code === "REPLY_SUPERSEDED" || code === "CHAT_LIMIT") { setPending(null); await load(); return; }
      setPending({ clientId, text, state: "failed", error: code === "REPLY_FAILED" ? "No reply yet." : "Didn't send." });
    }
  }

  function submit() {
    const text = draft.trim();
    if (!text || pending || atLimit) return;
    setDraft("");
    void send(text.slice(0, CHAT_LIMITS.max_message_chars), crypto.randomUUID());
  }

  // Enter sends — except while an IME is composing: Enter there confirms the
  // kana → kanji conversion. Safari can end the composition just before the
  // Enter keydown arrives, so an Enter right after compositionend counts as
  // part of it too.
  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key !== "Enter" || e.shiftKey) return;
    const ne = e.nativeEvent;
    if (ne.isComposing || ne.keyCode === 229 || composing.current) return;
    e.preventDefault();
    if (performance.now() - composedAt.current < 150) return;
    submit();
  }

  async function askHint() {
    if (hint?.state === "ready") { setHint(null); return; }
    setHint({ state: "loading" });
    try {
      const r = await fetchChatHint(chatId);
      setHint({ state: "ready", suggestions: r.suggestions });
    } catch {
      setHint({ state: "error" });
    }
  }

  function pickSuggestion(s: ChatHintSuggestion) {
    setDraft(s.text);
    setHint(null);
    inputRef.current?.focus();
  }

  async function end() {
    setEnding(true);
    setEndError(null);
    try {
      const r = await endChat(chatId);
      if (r.discarded) onDiscarded(); else onEnded(chatId);
    } catch (e) {
      setEndError(e instanceof Error ? e.message : "Couldn't end the chat");
      setEnding(false);
    }
  }

  const storedPending = pending && view.messages.some((m) => m.client_id === pending.clientId);
  const statusNode = pending && (
    <div className={`chat-line__status ${pending.state === "failed" ? "is-failed" : ""}`} role={pending.state === "failed" ? "alert" : "status"}>
      {pending.state === "sending" ? "Sending…" : (
        <>
          <span>{pending.error ?? "Didn't send."}</span>
          <button type="button" className="chat-line__retry" onClick={() => void send(pending.text, pending.clientId)}>Retry</button>
        </>
      )}
    </div>
  );

  const style = kb ? { position: "fixed" as const, top: kb.top, left: 0, right: 0, height: kb.height } : undefined;
  return (
    <main className={`screen screen--practice chat${furigana ? "" : " chat--no-furigana"}${kb ? " is-kb" : ""}`} style={style}>
      <div className="scene-bar chat-bar">
        <button type="button" className="practice-bar__close" onClick={onClose} aria-label="Close chat, keep it for later">
          <IconClose />
        </button>
        <h1 className="scene-bar__title">{scenarioTitle(view.chat.scenario)}</h1>
        <button type="button" className="scene-bar__furigana jp" aria-pressed={furigana} aria-label="Furigana"
                onClick={() => setFurigana((v) => !v)}>
          ふりがな
        </button>
        <button type="button" className="chat-bar__end" onClick={() => setConfirmEnd(true)}>End</button>
      </div>

      <div className="chat__body" ref={bodyRef}>
        <p className="chat__intro">
          {view.chat.jlpt_level} · Tap your partner's lines for English.
        </p>
        <ChatTranscript chatId={chatId} messages={view.messages}
                        statusFor={storedPending && statusNode ? { clientId: pending!.clientId, node: statusNode } : null} />
        {pending && !storedPending && (
          <div className="chat-line chat-line--learner">
            <p className="chat-bubble chat-bubble--learner jp is-pending">{pending.text}</p>
            {statusNode}
          </div>
        )}
        {busy && <p className="chat__typing" aria-label="Your partner is replying"><span /><span /><span /></p>}
      </div>

      <div className="chat__foot">
        {hint && (
          <div className="chat-hint" aria-label="Hint">
            {hint.state === "loading" && <p className="chat-hint__note" role="status">Thinking of something to say…</p>}
            {hint.state === "error" && <p className="chat-hint__note" role="alert">Couldn't get a hint. Try again.</p>}
            {hint.state === "ready" && (
              <>
                <p className="chat-hint__note">Tap one to put it in the box, then change it if you like.</p>
                {hint.suggestions.map((s, i) => (
                  <button key={i} type="button" className="chat-hint__option" aria-label={`${s.text} ${s.english}`}
                          onClick={() => pickSuggestion(s)}>
                    <span className="chat-hint__jp jp"><RubyText html={s.text_ruby} /></span>
                    <span className="chat-hint__en">{s.english}</span>
                  </button>
                ))}
              </>
            )}
          </div>
        )}
        {atLimit ? (
          <div className="chat__limit">
            <p>That's the end of this chat.</p>
            <button type="button" className="cta cta--primary cta--block" onClick={() => setConfirmEnd(true)}>End and see how it went</button>
          </div>
        ) : (
          <div className="chat-compose">
            <button type="button" className="chat-compose__hint" aria-pressed={hint?.state === "ready"}
                    disabled={hint?.state === "loading" || !!pending} onClick={() => void askHint()}>
              Hint
            </button>
            <textarea
              ref={inputRef}
              className="chat-compose__input jp"
              aria-label="Your message"
              placeholder="日本語で…"
              rows={1}
              maxLength={CHAT_LIMITS.max_message_chars}
              enterKeyHint="send"
              autoComplete="off"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onKeyDown}
              onCompositionStart={() => { composing.current = true; }}
              onCompositionEnd={() => { composing.current = false; composedAt.current = performance.now(); }}
            />
            <button type="button" className="chat-compose__send" disabled={!draft.trim() || !!pending}
                    onClick={submit}>
              Send
            </button>
          </div>
        )}
        {!atLimit && left <= 5 && <p className="chat__left">{left} {left === 1 ? "message" : "messages"} left in this chat</p>}
      </div>

      {confirmEnd && (
        <div className="sheet" role="dialog" aria-modal="true" aria-label="End this chat"
             onClick={ending ? undefined : () => setConfirmEnd(false)}>
          <div className="sheet__panel confirm" onClick={(e) => e.stopPropagation()}>
            <div className="sheet__bar"><span className="sheet__kicker">End chat</span></div>
            <p className="confirm__title">End this chat?</p>
            <p className="confirm__body">
              {view.chat.learner_message_count === 0
                ? "You haven't said anything yet, so there's nothing to look over. The chat will be thrown away."
                : "We'll look over what you wrote, and your practice cards move based on how you used them."}
            </p>
            {endError && <p className="scene__error" role="alert">Couldn't end: {endError}</p>}
            <div className="confirm__actions">
              <button type="button" className="cta cta--primary cta--lg cta--block" disabled={ending} onClick={() => void end()}>
                {ending ? "Ending…" : "End chat"}
              </button>
              <button type="button" className="linkbtn" disabled={ending} onClick={() => setConfirmEnd(false)}>Keep chatting</button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
