import { useCallback, useEffect, useState } from "react";
import { CHAT_SURPRISE_IDS, type ChatHomeResponse, type ChatScenarioId, type JlptLevel } from "@nihongo/shared";
import { endChat, fetchChatHome, startChat, updateJlptLevel } from "../api-hooks";
import { ApiError } from "../api";
import { IconChevron, IconClose } from "../components/icons";
import { scenarioTitle } from "../components/ChatRow";
import { ChatConversation } from "./ChatConversation";
import { ChatAnalysis } from "./ChatAnalysis";

export type ChatPage =
  | { kind: "setup" }
  | { kind: "chat"; id: string }
  // A past chat opened from setup closes back to setup.
  | { kind: "analysis"; id: string; fromSetup?: boolean };

type Props = {
  initial: ChatPage;
  onExit: () => void;
  onOpenLesson: (lessonId: string) => void;
};

// Live chat: setup → the conversation → the analysis. Closing the
// conversation (✕) keeps it active and lands on setup, which offers Resume or
// End; Today's row resumes it directly.
export function ChatScreen({ initial, onExit, onOpenLesson }: Props) {
  const [page, setPage] = useState<ChatPage>(initial);
  const toSetup = useCallback(() => setPage({ kind: "setup" }), []);
  const toAnalysis = useCallback((id: string) => setPage({ kind: "analysis", id }), []);

  if (page.kind === "chat") {
    return <ChatConversation key={page.id} chatId={page.id} onClose={toSetup} onEnded={toAnalysis} onDiscarded={toSetup} />;
  }
  if (page.kind === "analysis") {
    return <ChatAnalysis key={page.id} chatId={page.id} onClose={page.fromSetup ? toSetup : onExit} onOpenLesson={onOpenLesson} />;
  }
  return <ChatSetup onExit={onExit} onOpen={setPage} />;
}

const LEVELS: JlptLevel[] = ["N5", "N4", "N3", "N2", "N1"];

function shortDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function ChatSetup({ onExit, onOpen }: { onExit: () => void; onOpen: (p: ChatPage) => void }) {
  const [home, setHome] = useState<ChatHomeResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [levelError, setLevelError] = useState(false);

  const load = useCallback(() => {
    fetchChatHome().then(setHome).catch((e) => setError(e instanceof Error ? e.message : "load failed"));
  }, []);
  useEffect(() => { load(); }, [load]);

  if (error && !home) {
    return (
      <main className="screen screen--centered">
        <p role="alert">Couldn't load live chat: {error}</p>
        <button type="button" className="cta cta--primary" onClick={onExit}>Back to Today</button>
      </main>
    );
  }
  if (!home) return <main className="screen screen--centered">Loading…</main>;

  async function start(id: ChatScenarioId, key: string) {
    setBusy(key);
    setError(null);
    try {
      const r = await startChat(id);
      onOpen({ kind: "chat", id: r.chat.chat.id });
    } catch (e) {
      // Another chat is already going (another tab, say): resume that one.
      if (e instanceof ApiError && e.code === "CHAT_ACTIVE") { setBusy(null); load(); return; }
      setError(e instanceof Error ? e.message : "Couldn't start the chat");
      setBusy(null);
    }
  }

  async function endActive(id: string) {
    setBusy("end");
    try {
      const r = await endChat(id);
      if (r.discarded) { setBusy(null); load(); } else onOpen({ kind: "analysis", id });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't end the chat");
      setBusy(null);
    }
  }

  function chooseLevel(l: JlptLevel) {
    if (!home || l === home.jlpt_level) return;
    const prev = home.jlpt_level;
    setHome({ ...home, jlpt_level: l });
    setLevelError(false);
    updateJlptLevel(l).catch(() => { setHome((h) => h && { ...h, jlpt_level: prev }); setLevelError(true); });
  }

  const active = home.active;
  const locked = !!active || busy !== null;
  const scenes = home.scenarios.filter((s) => s.id !== "free");
  const surprise = () => {
    const pick = CHAT_SURPRISE_IDS[Math.floor(Math.random() * CHAT_SURPRISE_IDS.length)]!;
    void start(pick, "surprise");
  };

  return (
    <main className="screen screen--flush chat-setup">
      <div className="scene-bar chat-bar">
        <button type="button" className="practice-bar__close" onClick={onExit} aria-label="Back to Today"><IconClose /></button>
        <h1 className="scene-bar__title">Live chat</h1>
      </div>

      <div className="chat-setup__level">
        <span className="chat-setup__label" id="chat-level-label">My level</span>
        <div className="settings__segmented" role="radiogroup" aria-labelledby="chat-level-label">
          {LEVELS.map((l) => (
            <button key={l} type="button" role="radio" className="settings__segment" aria-checked={l === home.jlpt_level}
                    onClick={() => chooseLevel(l)}>{l}</button>
          ))}
        </div>
        <span className="chat-setup__hint" role={levelError ? "alert" : undefined}>
          {levelError ? "Couldn't save. Try again." : active ? "For new chats. The one in progress keeps its level." : "Your partner keeps to this level."}
        </span>
      </div>

      {error && <p className="scene__error chat-setup__error" role="alert">{error}</p>}

      {active && (
        <section className="chat-setup__active" aria-label="Chat in progress">
          <span className="chat-setup__kicker">In progress</span>
          <span className="chat-setup__active-title">{scenarioTitle(active.scenario)}</span>
          <span className="chat-setup__active-meta">
            {active.learner_message_count} {active.learner_message_count === 1 ? "message" : "messages"} · {active.jlpt_level}
          </span>
          <div className="chat-setup__active-actions">
            <button type="button" className="cta cta--primary" disabled={busy !== null} onClick={() => onOpen({ kind: "chat", id: active.id })}>
              Resume
            </button>
            <button type="button" className="cta" disabled={busy !== null} onClick={() => void endActive(active.id)}>
              {busy === "end" ? "Ending…" : "End"}
            </button>
          </div>
          <span className="chat-setup__hint">End it to start a new one.</span>
        </section>
      )}

      <section className="chat-setup__start" aria-label="Start a chat">
        <div className="chat-setup__quick">
          <button type="button" className="chat-setup__quick-btn" disabled={locked} onClick={() => void start("free", "free")}>
            <span className="chat-setup__quick-title">{busy === "free" ? "Starting…" : "Just chat"}</span>
            <span className="chat-setup__quick-sub">About anything</span>
          </button>
          <button type="button" className="chat-setup__quick-btn" disabled={locked} onClick={surprise}>
            <span className="chat-setup__quick-title">{busy === "surprise" ? "Starting…" : "Surprise me"}</span>
            <span className="chat-setup__quick-sub">A random scene</span>
          </button>
        </div>

        <h2 className="chat-setup__h">Scenarios</h2>
        <ul className="chat-setup__list">
          {scenes.map((s) => (
            <li key={s.id}>
              <button type="button" className="chat-setup__scene" disabled={locked} onClick={() => void start(s.id, s.id)}>
                <span className="chat-setup__scene-body">
                  <span className="chat-setup__scene-title">{busy === s.id ? "Starting…" : s.title}</span>
                  <span className="chat-setup__scene-sub">{s.description}</span>
                </span>
                <span className="today-lesson__chev"><IconChevron /></span>
              </button>
            </li>
          ))}
        </ul>
      </section>

      {home.recent.length > 0 && (
        <section aria-labelledby="chat-past">
          <h2 className="chat-setup__h" id="chat-past">Past chats</h2>
          <ul className="chat-setup__list">
            {home.recent.map((c) => (
              <li key={c.id}>
                <button type="button" className="chat-setup__scene" onClick={() => onOpen({ kind: "analysis", id: c.id, fromSetup: true })}>
                  <span className="chat-setup__scene-body">
                    <span className="chat-setup__scene-title">{scenarioTitle(c.scenario)}</span>
                    <span className="chat-setup__scene-sub">
                      {shortDate(c.ended_at ?? c.started_at)} · {c.learner_message_count} {c.learner_message_count === 1 ? "message" : "messages"}
                    </span>
                  </span>
                  <span className="today-lesson__chev"><IconChevron /></span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
