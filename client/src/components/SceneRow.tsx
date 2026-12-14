import { useCallback, useEffect, useState } from "react";
import type { SceneTodayResponse, SceneView } from "@nihongo/shared";
import { fetchTodayScene, retryScene } from "../api-hooks";
import { IconChevron } from "./icons";

const POLL_MS = 2500;

// Rough minutes for a scene: reading the lines, two questions, the blanks.
export function sceneMinutes(scene: SceneView): number {
  const c = scene.content;
  return Math.min(5, Math.max(3, Math.round(1.5 + c.lines.length * 0.2 + c.blanks.length * 0.25)));
}

type Props = { onOpen: () => void };

// Today's scene, under the practice hero: one short real-life scene a day,
// built from words already drilled. Styled like the "Today's lesson" row.
// Polls while the scene is being written.
export function SceneRow({ onOpen }: Props) {
  const [state, setState] = useState<SceneTodayResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [retrying, setRetrying] = useState(false);

  const load = useCallback(() => {
    fetchTodayScene().then((s) => { setState(s); setFailed(false); }).catch(() => setFailed(true));
  }, []);
  useEffect(() => { load(); }, [load]);
  const preparing = state?.state === "preparing";
  useEffect(() => {
    if (!preparing) return;
    const t = setInterval(load, POLL_MS);
    return () => clearInterval(t);
  }, [preparing, load]);

  async function retry(id: string) {
    setRetrying(true);
    try { setState(await retryScene(id)); } catch { load(); } finally { setRetrying(false); }
  }

  if (failed && !state) return null;
  if (!state) return null;

  const icon = <span className="today-lesson__icon today-scene__glyph" aria-hidden="true">場</span>;
  const kicker = <span className="today-lesson__kicker">Today's scene</span>;

  if (state.state === "not_enough") {
    return (
      <div className="today-lesson today-scene today-lesson--empty" role="group" aria-label="Today's scene">
        {icon}
        <span className="today-lesson__body">
          {kicker}
          <span className="today-scene__note">Not enough practiced words yet, keep drilling</span>
          <span className="today-lesson__meta">{state.eligible_count} of {state.needed} words ready</span>
        </span>
      </div>
    );
  }
  if (state.state === "preparing") {
    return (
      <div className="today-lesson today-scene" role="status" aria-label="Today's scene">
        {icon}
        <span className="today-lesson__body">
          {kicker}
          <span className="today-lesson__title">Preparing today's scene…</span>
          <span className="today-lesson__meta">Writing it from words you've drilled</span>
        </span>
      </div>
    );
  }
  if (state.state === "error") {
    return (
      <div className="today-lesson today-scene today-scene--wrap" role="group" aria-label="Today's scene">
        {icon}
        <span className="today-lesson__body">
          {kicker}
          <span className="today-lesson__title">Couldn't write today's scene</span>
          <span className="today-lesson__meta">Generation failed. Try again.</span>
        </span>
        <button type="button" className="cta today-scene__retry" disabled={retrying}
                onClick={() => retry(state.scene_id)}>
          {retrying ? "Retrying…" : "Retry"}
        </button>
      </div>
    );
  }

  const scene = state.scene;
  const words = scene.content.targets.length;
  const p = scene.progress;
  const meta = p.step === "done"
    ? <><span className="today-scene__check" aria-hidden="true">✓</span> Done{p.score ? ` · ${p.score.correct}/${p.score.total}` : ""} · see you tomorrow</>
    : p.step === "read"
      ? <>{words} words · Resume</>
      : <>{words} words · about {sceneMinutes(scene)} min</>;
  return (
    <button type="button" className={`today-lesson today-scene ${p.step === "done" ? "is-done" : ""}`} onClick={onOpen}>
      {icon}
      <span className="today-lesson__body">
        {kicker}
        <span className="today-lesson__title">{scene.content.title}</span>
        <span className="today-lesson__meta">{meta}</span>
      </span>
      <span className="today-lesson__chev"><IconChevron /></span>
    </button>
  );
}
