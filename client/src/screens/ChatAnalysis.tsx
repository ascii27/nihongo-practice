import { useCallback, useEffect, useState } from "react";
import type { ChatCardResult, ChatStudyArea, ChatView } from "@nihongo/shared";
import { MISTAKE_KIND_LABEL, RATING_LABEL } from "../lib/chat";
import { actOnChatStudyArea, addChatWord, fetchChat, retryChatAnalysis } from "../api-hooks";
import { ChatTranscript } from "../components/ChatTranscript";
import { IconClose } from "../components/icons";
import { scenarioTitle } from "../components/ChatRow";

const POLL_MS = 2000;
export const MAX_CORRECTIONS = 5;

type Props = {
  chatId: string;
  onClose: () => void;
  onOpenLesson: (lessonId: string) => void;
};


// What the chat did to one card, in words.
export function cardLine(c: ChatCardResult): { mark: "up" | "due" | "same"; label: string } {
  if (c.effect === "promoted") return { mark: "up", label: "Used well · moved up a box" };
  if (c.effect === "made_due") return { mark: "due", label: "Needs another look · due now" };
  if (c.effect === "kept_due") return { mark: "due", label: "Needs another look · still due" };
  if (c.effect === "skipped") return { mark: "same", label: "Not changed" };
  switch (c.outcome) {
    case "used": return { mark: "same", label: "Used well · not due yet, so no change" };
    case "copied": return { mark: "same", label: "From a hint · no change" };
    case "unclear": return { mark: "same", label: "Hard to tell · no change" };
    case "misused": return { mark: "due", label: "Needs another look" };
    default: return { mark: "same", label: "Didn't come up · no change" };
  }
}

export function ChatAnalysis({ chatId, onClose, onOpenLesson }: Props) {
  const [view, setView] = useState<ChatView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reread, setReread] = useState(false);
  const [retrying, setRetrying] = useState(false);

  const load = useCallback(() => {
    fetchChat(chatId)
      .then((r) => { setView(r.chat); setError(null); })
      .catch((e) => setError(e instanceof Error ? e.message : "load failed"));
  }, [chatId]);
  useEffect(() => { load(); }, [load]);

  const status = view?.analysis?.status;
  const creating = view?.study_areas.some((a) => a.status === "creating");
  useEffect(() => {
    if (status !== "running" && !creating) return;
    const t = setInterval(load, POLL_MS);
    return () => clearInterval(t);
  }, [status, creating, load]);

  async function retry() {
    setRetrying(true);
    try { await retryChatAnalysis(chatId); } catch { /* the reload shows where it stands */ }
    load();
    setRetrying(false);
  }

  if (error && !view) {
    return (
      <main className="screen screen--centered">
        <p role="alert">Couldn't load the chat: {error}</p>
        <button type="button" className="cta cta--primary" onClick={onClose}>Back</button>
      </main>
    );
  }
  if (!view) return <main className="screen screen--centered">Loading…</main>;

  const a = view.analysis;
  const title = scenarioTitle(view.chat.scenario);
  const bar = (
    <div className="scene-bar chat-bar">
      <button type="button" className="practice-bar__close" onClick={onClose} aria-label="Close"><IconClose /></button>
      <h1 className="scene-bar__title">{title}</h1>
      {a?.status === "done" && (
        <button type="button" className="chat-bar__end" aria-pressed={reread} onClick={() => setReread((r) => !r)}>
          {reread ? "Results" : "Reread"}
        </button>
      )}
    </div>
  );

  if (a?.status === "running") {
    return (
      <main className="screen screen--practice chat">
        {bar}
        <div className="chat-analysis__wait" role="status">
          <div className="summary__seal chat-analysis__seal">見</div>
          <p className="chat-analysis__wait-title">Looking over your chat…</p>
          <p className="chat-analysis__wait-sub">Checking what you wrote and how you used your cards.</p>
        </div>
      </main>
    );
  }

  const foot = (
    <div className="scene__foot">
      <button type="button" className="cta cta--primary cta--lg cta--block" onClick={onClose}>Done</button>
    </div>
  );

  if (reread || !a || a.status === "failed") {
    return (
      <main className="screen screen--practice chat">
        {bar}
        <div className="chat__body">
          {a?.status === "failed" && (
            <div className="chat-analysis__failed" role="alert">
              <p>Couldn't look over this chat.</p>
              <button type="button" className="cta cta--primary" disabled={retrying} onClick={() => void retry()}>
                {retrying ? "Trying…" : "Try again"}
              </button>
            </div>
          )}
          {!a && <p className="chat__intro">This chat wasn't looked over.</p>}
          <ChatTranscript chatId={chatId} messages={view.messages} />
        </div>
        {foot}
      </main>
    );
  }

  const shown = view.mistakes.slice(0, MAX_CORRECTIONS);
  const more = view.mistakes.length - shown.length;
  const hasSuggestions = view.study_areas.length > 0 || a.missing_words.length > 0;
  const messageNo = new Map(view.messages.filter((m) => m.role === "learner").map((m, i) => [m.id, i + 1]));

  return (
    <main className="screen screen--practice chat">
      {bar}
      <div className="chat__body chat-analysis">
        <section aria-labelledby="ca-summary">
          <h2 className="chat-analysis__h" id="ca-summary">How it went</h2>
          <p className="chat-analysis__summary">{a.summary}</p>
          <p className="chat-analysis__meta">
            {view.chat.learner_message_count} {view.chat.learner_message_count === 1 ? "message" : "messages"} · {view.chat.jlpt_level}
          </p>
        </section>

        <section aria-labelledby="ca-corrections">
          <h2 className="chat-analysis__h" id="ca-corrections">Corrections</h2>
          {shown.length === 0 ? (
            <p className="chat-analysis__empty">Nothing to correct. Nicely done.</p>
          ) : (
            <ul className="chat-analysis__list">
              {shown.map((m) => (
                <li key={m.id} className="chat-fix">
                  <span className="chat-fix__kind">{MISTAKE_KIND_LABEL[m.kind]}{messageNo.has(m.message_id) ? ` · message ${messageNo.get(m.message_id)}` : ""}</span>
                  <span className="chat-fix__from jp"><s>{m.original}</s></span>
                  <span className="chat-fix__to jp">→ {m.correction}</span>
                  <span className="chat-fix__why">{m.explanation}</span>
                </li>
              ))}
            </ul>
          )}
          {more > 0 && <p className="chat-analysis__more">Showing {MAX_CORRECTIONS} of {view.mistakes.length}.</p>}
        </section>

        {view.cards.length > 0 && (
          <section aria-labelledby="ca-cards">
            <h2 className="chat-analysis__h" id="ca-cards">Your cards</h2>
            <ul className="chat-analysis__list">
              {view.cards.map((c) => {
                const l = cardLine(c);
                return (
                  <li key={c.item_id} className={`chat-card chat-card--${l.mark}`}>
                    <span className="chat-card__mark" aria-hidden="true">{l.mark === "up" ? "↑" : l.mark === "due" ? "↺" : "·"}</span>
                    <span className="chat-card__word jp">{c.word}</span>
                    <span className="chat-card__label">{l.label}</span>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {a.areas.length > 0 && (
          <section aria-labelledby="ca-grammar">
            <h2 className="chat-analysis__h" id="ca-grammar">Grammar overall</h2>
            <ul className="chat-analysis__list">
              {a.areas.map((g, i) => (
                <li key={i} className="chat-area">
                  <span className="chat-area__name">{g.area}</span>
                  <span className={`stats__chat-rating stats__chat-rating--${g.rating}`}>{RATING_LABEL[g.rating]}</span>
                  {g.note && <span className="chat-area__note">{g.note}</span>}
                </li>
              ))}
            </ul>
          </section>
        )}

        {hasSuggestions && (
          <section aria-labelledby="ca-suggest" className="chat-suggest">
            <h2 className="chat-analysis__h" id="ca-suggest">Suggestions</h2>
            <p className="chat-suggest__note">Ideas for what to study next. These aren't mistakes.</p>
            {view.study_areas.length > 0 && (
              <ul className="chat-analysis__list">
                {view.study_areas.map((s) => (
                  <StudyArea key={s.position} chatId={chatId} area={s} onOpenLesson={onOpenLesson}
                             onChange={(n) => setView((v) => v && ({ ...v, study_areas: v.study_areas.map((x) => (x.position === n.position ? n : x)) }))} />
                ))}
              </ul>
            )}
            {a.missing_words.length > 0 && (
              <>
                <h3 className="chat-suggest__sub">Words you reached for</h3>
                <ul className="chat-analysis__list">
                  {a.missing_words.map((w, i) => (
                    <MissingWord key={i} chatId={chatId} index={i} word={w}
                                 onAdded={(id) => setView((v) => v && v.analysis && ({
                                   ...v, analysis: { ...v.analysis, missing_words: v.analysis.missing_words.map((x, j) => (j === i ? { ...x, item_id: id } : x)) },
                                 }))} />
                  ))}
                </ul>
              </>
            )}
          </section>
        )}
      </div>
      {foot}
    </main>
  );
}

function StudyArea({ chatId, area, onChange, onOpenLesson }: {
  chatId: string; area: ChatStudyArea; onChange: (a: ChatStudyArea) => void; onOpenLesson: (id: string) => void;
}) {
  const [busy, setBusy] = useState<null | "card" | "lesson" | "dismiss">(null);
  const [error, setError] = useState<string | null>(null);

  async function act(action: "card" | "lesson" | "dismiss") {
    setBusy(action);
    setError(null);
    try {
      onChange((await actOnChatStudyArea(chatId, area.position, action)).study_area);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't do that");
    } finally {
      setBusy(null);
    }
  }

  let state;
  if (area.status === "card") state = <p className="chat-study__done">✓ Grammar card added. It's tagged “From chat”.</p>;
  else if (area.status === "lesson") {
    state = (
      <div className="chat-study__row">
        <p className="chat-study__done">✓ Lesson made</p>
        {area.lesson_id && <button type="button" className="chat-study__btn" onClick={() => onOpenLesson(area.lesson_id!)}>Open lesson</button>}
      </div>
    );
  } else if (area.status === "dismissed") state = <p className="chat-study__done is-muted">Not now. It'll come back if it keeps coming up.</p>;
  else if (area.status === "creating") state = <p className="chat-study__done is-muted" role="status">Working on it…</p>;
  else {
    state = (
      <div className="chat-study__row">
        <button type="button" className="chat-study__btn chat-study__btn--primary" disabled={!!busy} onClick={() => void act("card")}>
          {busy === "card" ? "Adding…" : "Study this"}
        </button>
        <button type="button" className="chat-study__btn" disabled={!!busy} onClick={() => void act("lesson")}>
          {busy === "lesson" ? "Making…" : "Make a lesson"}
        </button>
        <button type="button" className="chat-study__btn chat-study__btn--quiet" disabled={!!busy} onClick={() => void act("dismiss")}>
          Not now
        </button>
      </div>
    );
  }

  return (
    <li className="chat-study" aria-label={`Suggestion: ${area.title}`}>
      <span className="chat-study__title jp">{area.title}</span>
      <span className="chat-study__detail">{area.detail}</span>
      {area.occurrences > 1 && <span className="chat-study__count">Came up {area.occurrences} times in your recent chats</span>}
      {state}
      {error && <p className="scene__error" role="alert">{error}</p>}
    </li>
  );
}

function MissingWord({ chatId, index, word, onAdded }: {
  chatId: string; index: number; word: { english: string; japanese: string; reading: string; item_id: string | null };
  onAdded: (id: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  async function add() {
    setBusy(true);
    setError(false);
    try { onAdded((await addChatWord(chatId, index)).item_id); } catch { setError(true); } finally { setBusy(false); }
  }
  return (
    <li className="chat-word">
      <span className="chat-word__body">
        <span className="chat-word__jp jp">{word.japanese}{word.reading && word.reading !== word.japanese ? <span className="chat-word__reading">（{word.reading}）</span> : null}</span>
        <span className="chat-word__en">{word.english}</span>
      </span>
      {word.item_id
        ? <span className="chat-study__done">✓ Added</span>
        : <button type="button" className="chat-study__btn" disabled={busy} onClick={() => void add()}
                  aria-label={`Add ${word.japanese} as a card`}>{busy ? "Adding…" : error ? "Try again" : "Add card"}</button>}
    </li>
  );
}
