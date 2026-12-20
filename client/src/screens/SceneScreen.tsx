import { useEffect, useRef, useState } from "react";
import type { SceneContent, SceneProgress, SceneView } from "@nihongo/shared";
import { fetchTodayScene, submitSceneAttempt } from "../api-hooks";
import { RubyText } from "../components/RubyText";
import { ItemDetailSheet } from "../components/ItemDetailSheet";
import { IconClose } from "../components/icons";

type Props = { onExit: () => void };

// Read → (two questions) → Fill in → finish. A finished scene reopens on the
// finish screen, read-only: there is no going again.
type Phase =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "read" }
  | { kind: "questions"; index: number }
  | { kind: "fill"; index: number }
  | { kind: "finish" }
  | { kind: "review" };

type Choice = { chosen: number };

export function SceneScreen({ onExit }: Props) {
  const [scene, setScene] = useState<SceneView | null>(null);
  const [progress, setProgress] = useState<SceneProgress | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [english, setEnglish] = useState(false);
  // Furigana start hidden: the scene is for recalling words, not reading
  // them off the ruby. Not persisted, so every scene opens hidden.
  const [furigana, setFurigana] = useState(false);
  const [gloss, setGloss] = useState<number | null>(null);
  const [lookedUp, setLookedUp] = useState<Set<string>>(new Set());
  const [answers, setAnswers] = useState<Choice[]>([]);     // comprehension
  const [fills, setFills] = useState<Choice[]>([]);         // blanks
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [lookBack, setLookBack] = useState(false);
  const [openItem, setOpenItem] = useState<string | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    fetchTodayScene()
      .then((r) => {
        if (cancelled) return;
        if (r.state !== "ready") { setPhase({ kind: "error", message: "Today's scene isn't ready yet." }); return; }
        setScene(r.scene);
        setProgress(r.scene.progress);
        const step = r.scene.progress.step;
        setPhase(step === "done" ? { kind: "finish" } : step === "read" ? { kind: "fill", index: 0 } : { kind: "read" });
      })
      .catch(() => { if (!cancelled) setPhase({ kind: "error", message: "Couldn't load today's scene." }); });
    return () => { cancelled = true; };
  }, []);

  // Each phase starts at the top of the scene.
  const phaseKey = phase.kind === "questions" || phase.kind === "fill" ? `${phase.kind}` : phase.kind;
  useEffect(() => { bodyRef.current?.scrollTo?.({ top: 0 }); setGloss(null); }, [phaseKey]);

  // Keep the active blank in view.
  const fillIndex = phase.kind === "fill" ? phase.index : -1;
  useEffect(() => {
    if (fillIndex < 0) return;
    bodyRef.current?.querySelector(".scene__blank.is-active")?.scrollIntoView?.({ block: "center", behavior: "smooth" });
  }, [fillIndex]);

  if (phase.kind === "loading") return <main className="screen screen--centered">Loading…</main>;
  if (phase.kind === "error" || !scene || !progress) {
    return (
      <main className="screen screen--centered">
        <p role="alert">{phase.kind === "error" ? phase.message : "Couldn't load today's scene."}</p>
        <button type="button" className="cta cta--primary" onClick={onExit}>Back to Today</button>
      </main>
    );
  }

  const c = scene.content;

  function tapWord(i: number) {
    setGloss((g) => (g === i ? null : i));
    const id = c.glosses[i]?.item_id;
    if (id) setLookedUp((s) => (s.has(id) ? s : new Set(s).add(id)));
  }

  async function save(fn: () => Promise<SceneProgress>, next: Phase) {
    setSaving(true);
    setSaveError(null);
    try {
      setProgress(await fn());
      setPhase(next);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "Couldn't save");
    } finally {
      setSaving(false);
    }
  }

  const finishRead = () => save(async () => (await submitSceneAttempt(scene.id, {
    step: "read",
    comprehension: answers.map((a, i) => ({ question_index: i, chosen_index: a.chosen })),
    looked_up: [...lookedUp],
  })).progress, { kind: "fill", index: 0 });

  const finishFill = () => save(async () => (await submitSceneAttempt(scene.id, {
    step: "fill",
    answers: fills.map((a, i) => ({ blank_index: i, chosen_index: a.chosen })),
    looked_up: [...lookedUp],
  })).progress, { kind: "finish" });

  const sceneClass = `screen screen--practice scene${furigana ? "" : " scene--no-furigana"}`;
  const stepNo = phase.kind === "read" || phase.kind === "questions" ? 1 : phase.kind === "fill" ? 2 : 3;
  const topBar = (
    <div className="scene-bar">
      <button type="button" className="practice-bar__close" onClick={onExit} aria-label="Close scene"><IconClose /></button>
      <h1 className="scene-bar__title">{c.title}</h1>
      <button type="button" className="scene-bar__furigana jp" aria-pressed={furigana} aria-label="Furigana"
              onClick={() => setFurigana((v) => !v)}>
        ふりがな
      </button>
      <ol className="scene-bar__dots" aria-label={stepNo <= 2 ? `Step ${stepNo} of 2` : "Done"}>
        {[1, 2].map((n) => (
          <li key={n} className={`scene-bar__dot ${n === stepNo ? "is-current" : n < stepNo ? "is-done" : ""}`} />
        ))}
      </ol>
    </div>
  );

  const glossCard = gloss !== null && c.glosses[gloss] ? (
    <div className="scene__gloss" role="status">
      <span className="scene__gloss-word jp">{c.glosses[gloss]!.surface}</span>
      {c.glosses[gloss]!.reading && <span className="scene__gloss-reading jp">{c.glosses[gloss]!.reading}</span>}
      <span className="scene__gloss-meaning">{c.glosses[gloss]!.meaning}</span>
    </div>
  ) : null;

  // ----- Finish -----
  if (phase.kind === "finish") {
    const results = new Map(progress.word_results.map((w) => [w.item_id, w]));
    return (
      <main className={sceneClass}>
        {topBar}
        <div className="scene__body" ref={bodyRef}>
          <div className="scene-finish">
            <div className="summary__seal">了</div>
            <h2 className="summary__title">Done, see you tomorrow</h2>
            {progress.score && (
              <p className="summary__sub">{progress.score.correct} of {progress.score.total} blanks right</p>
            )}
            <ul className="scene-finish__words" aria-label="Words in this scene">
              {c.targets.map((t) => {
                const r = results.get(t.item_id);
                const mark = r?.correct === true ? "got" : r?.correct === false ? "missed" : "read";
                return (
                  <li key={t.item_id}>
                    <button type="button" className={`scene-word scene-word--${mark}`} onClick={() => setOpenItem(t.item_id)}
                            aria-label={`${t.word}, ${mark === "got" ? "got it" : mark === "missed" ? "missed" : "read"}. Open in Library`}>
                      <span className="scene-word__mark" aria-hidden="true">{mark === "got" ? "✓" : mark === "missed" ? "✗" : "·"}</span>
                      <span className="scene-word__body">
                        <span className="scene-word__word jp">{t.word}</span>
                        <span className="scene-word__meaning">{t.reading ? `${t.reading} · ` : ""}{t.meaning}</span>
                      </span>
                      <span className="scene-word__link">Library</span>
                    </button>
                  </li>
                );
              })}
            </ul>
            <button type="button" className="linkbtn" onClick={() => setPhase({ kind: "review" })}>Read the scene again</button>
          </div>
        </div>
        <div className="scene__foot">
          <button type="button" className="cta cta--primary cta--lg cta--block" onClick={onExit}>Back to Today</button>
        </div>
        {openItem && <ItemDetailSheet itemId={openItem} onClose={() => setOpenItem(null)} />}
      </main>
    );
  }

  // ----- Read (and the read-only review of a finished scene) -----
  if (phase.kind === "read" || phase.kind === "review") {
    return (
      <main className={sceneClass}>
        {topBar}
        <div className="scene__body" ref={bodyRef}>
          <p className="scene__kicker">{phase.kind === "read" ? "Step 1 · Read" : "Today's scene"}</p>
          <p className="scene__setting">{c.setting}</p>
          <SceneLines content={c} english={english} onTap={tapWord} active={gloss} />
        </div>
        <div className="scene__foot">
          {glossCard}
          <div className="scene__actions">
            <button type="button" className="cta scene__toggle" aria-pressed={english} onClick={() => setEnglish((e) => !e)}>
              {english ? "Hide English" : "Show English"}
            </button>
            {phase.kind === "read" ? (
              <button type="button" className="cta cta--primary scene__next" onClick={() => setPhase({ kind: "questions", index: 0 })}>
                Questions →
              </button>
            ) : (
              <button type="button" className="cta cta--primary scene__next" onClick={() => setPhase({ kind: "finish" })}>
                Back to results
              </button>
            )}
          </div>
        </div>
      </main>
    );
  }

  // ----- Comprehension questions -----
  if (phase.kind === "questions") {
    const i = phase.index;
    const q = c.questions[i]!;
    const a = answers[i];
    const isLast = i + 1 >= c.questions.length;
    return (
      <main className={sceneClass}>
        {topBar}
        <div className="scene__body" ref={bodyRef}>
          <p className="scene__kicker">Step 1 · Question {i + 1} of {c.questions.length}</p>
          <p className="scene__question">{q.question}</p>
          <div className="scene__options">
            {q.options.map((opt, idx) => (
              <OptionButton key={idx} label={opt} idx={idx} chosen={a?.chosen ?? null} answer={q.answer_index}
                            onChoose={() => { if (!a) setAnswers((xs) => { const n = [...xs]; n[i] = { chosen: idx }; return n; }); }} />
            ))}
          </div>
          <button type="button" className="linkbtn scene__lookback" aria-expanded={lookBack} onClick={() => setLookBack((v) => !v)}>
            {lookBack ? "Hide the scene" : "Look back at the scene"}
          </button>
          {lookBack && <SceneLines content={c} english={false} onTap={tapWord} active={gloss} />}
        </div>
        <div className="scene__foot">
          {glossCard}
          {saveError && <p className="scene__error" role="alert">Couldn't save: {saveError}</p>}
          <button type="button" className="cta cta--primary cta--lg cta--block" disabled={!a || saving}
                  onClick={() => (isLast ? finishRead() : setPhase({ kind: "questions", index: i + 1 }))}>
            {isLast ? (saving ? "Saving…" : "On to Fill in →") : "Next question →"}
          </button>
        </div>
      </main>
    );
  }

  // ----- Fill in -----
  const bi = phase.index;
  const blank = c.blanks[bi]!;
  const f = fills[bi];
  const isLastBlank = bi + 1 >= c.blanks.length;
  return (
    <main className={sceneClass}>
      {topBar}
      <div className="scene__body" ref={bodyRef}>
        <p className="scene__kicker">Step 2 · Fill in</p>
        <div className="scene__lines">
          {c.lines.map((l, li) => (
            <div key={li} className="scene-line">
              <span className="scene-line__speaker jp">{l.speaker}</span>
              <p className="scene-line__jp jp">
                {l.fill.map((s, si) => {
                  if ("ruby" in s) return <RubyText key={si} html={s.ruby} />;
                  const b = s.blank;
                  const done = fills[b];
                  const cls = done ? (done.chosen === c.blanks[b]!.answer_index ? "is-correct" : "is-wrong") : b === bi ? "is-active" : "";
                  return (
                    <span key={si} className={`scene__blank ${cls}`} aria-label={`Blank ${b + 1}`}>
                      {done ? c.blanks[b]!.answer : `（${b + 1}）`}
                    </span>
                  );
                })}
              </p>
            </div>
          ))}
        </div>
      </div>
      <div className="scene__foot">
        <p className="scene__foot-label">Blank {bi + 1} of {c.blanks.length}</p>
        <div className="scene__options scene__options--row">
          {blank.options.map((opt, idx) => (
            <OptionButton key={idx} label={opt} idx={idx} chosen={f?.chosen ?? null} answer={blank.answer_index} jp
                          onChoose={() => { if (!f) setFills((xs) => { const n = [...xs]; n[bi] = { chosen: idx }; return n; }); }} />
          ))}
        </div>
        {saveError && <p className="scene__error" role="alert">Couldn't save: {saveError}</p>}
        <button type="button" className="cta cta--primary cta--lg cta--block" disabled={!f || saving}
                onClick={() => (isLastBlank ? finishFill() : setPhase({ kind: "fill", index: bi + 1 }))}>
          {isLastBlank ? (saving ? "Saving…" : "Finish →") : "Next blank →"}
        </button>
      </div>
    </main>
  );
}

function SceneLines({ content, english, onTap, active }: {
  content: SceneContent; english: boolean; onTap: (gloss: number) => void; active: number | null;
}) {
  return (
    <div className="scene__lines">
      {content.lines.map((l, li) => (
        <div key={li} className="scene-line">
          <span className="scene-line__speaker jp">{l.speaker}</span>
          <p className="scene-line__jp jp">
            {l.segments.map((s, si) => (s.gloss === undefined
              ? <RubyText key={si} html={s.ruby} />
              : (
                <button key={si} type="button"
                        className={`scene__word ${content.glosses[s.gloss]?.item_id ? "is-target" : ""} ${active === s.gloss ? "is-active" : ""}`}
                        onClick={() => onTap(s.gloss!)}
                        aria-label={`${content.glosses[s.gloss]?.surface ?? ""}: show meaning`}>
                  <RubyText html={s.ruby} />
                </button>
              )))}
          </p>
          {english && <p className="scene-line__en">{l.en}</p>}
        </div>
      ))}
    </div>
  );
}

function OptionButton({ label, idx, chosen, answer, onChoose, jp }: {
  label: string; idx: number; chosen: number | null; answer: number; onChoose: () => void; jp?: boolean;
}) {
  const decided = chosen !== null;
  const isChosen = idx === chosen;
  const isCorrect = idx === answer;
  const cls = !decided ? "mc-option"
    : isChosen && isCorrect ? "mc-option mc-option--correct"
    : isChosen ? "mc-option mc-option--wrong"
    : isCorrect ? "mc-option mc-option--correct-reveal"
    : "mc-option mc-option--muted";
  return (
    <button type="button" className={`${cls} ${jp ? "jp" : "scene__option-en"}`} disabled={decided} aria-pressed={isChosen} onClick={onChoose}>
      {label}
      {decided && isCorrect && <span aria-hidden> ✓</span>}
      {decided && isChosen && !isCorrect && <span aria-hidden> ✗</span>}
    </button>
  );
}
