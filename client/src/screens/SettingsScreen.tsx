import { useEffect, useRef, useState } from "react";
import { auth } from "../auth";
import { fetchGenerations, fetchSettingsStatus, updateDailyTarget, updateJlptLevel } from "../api-hooks";
import { IconChevron } from "../components/icons";
import type { GenerationSummary, JlptLevel } from "@nihongo/shared";

const LEVELS: JlptLevel[] = ["N5", "N4", "N3", "N2", "N1"];

type Props = {
  onSignOut: () => void;
  onBack: () => void;
};

export function SettingsScreen({ onSignOut, onBack }: Props) {
  const [keyConfigured, setKeyConfigured] = useState<boolean | null>(null);
  const [generations, setGenerations] = useState<GenerationSummary[]>([]);
  const [target, setTarget] = useState<number | null>(null);
  const [targetError, setTargetError] = useState<string | null>(null);
  // Two refs guard `target` against races the optimistic stepper is prone to:
  //  - targetSeq identifies each step. If an older step's PATCH fails after a
  //    newer step has already superseded it, the old failure must not revert
  //    past the newer value — its catch handler checks it's still the most
  //    recent step before reverting.
  //  - targetPending counts PATCHes currently in flight. The load below only
  //    applies the fetched target when nothing is pending, so a slow first
  //    load can't stomp a step the learner already made.
  const targetSeq = useRef(0);
  const targetPending = useRef(0);
  // My level: same optimistic save, with the same two guards.
  const [level, setLevel] = useState<JlptLevel | null>(null);
  const [levelError, setLevelError] = useState<string | null>(null);
  const levelSeq = useRef(0);
  const levelPending = useRef(0);

  useEffect(() => {
    let cancelled = false;
    Promise.all([fetchSettingsStatus(), fetchGenerations(10)])
      .then(([status, gens]) => {
        if (cancelled) return;
        setKeyConfigured(status.ai_key_configured);
        if (targetPending.current === 0) setTarget(status.daily_review_target);
        if (levelPending.current === 0) setLevel(status.jlpt_level);
        setGenerations(gens.generations);
      })
      .catch(() => { if (!cancelled) setKeyConfigured(false); });
    return () => { cancelled = true; };
  }, []);

  function signOut() {
    auth.clear();
    onSignOut();
  }

  // Optimistic: the number moves immediately, and reverts if the PATCH fails —
  // unless a newer step has since superseded it (see targetSeq/targetPending above).
  function stepTarget(delta: number) {
    if (target === null) return;
    const next = Math.min(100, Math.max(10, target + delta));
    if (next === target) return;
    const prevTarget = target;
    const seq = ++targetSeq.current;
    targetPending.current++;
    setTarget(next);
    setTargetError(null);
    updateDailyTarget(next)
      .catch(() => {
        if (targetSeq.current !== seq) return;
        setTarget(prevTarget);
        setTargetError("Couldn't save — try again.");
      })
      .finally(() => { targetPending.current--; });
  }

  function chooseLevel(next: JlptLevel) {
    if (level === null || next === level) return;
    const prevLevel = level;
    const seq = ++levelSeq.current;
    levelPending.current++;
    setLevel(next);
    setLevelError(null);
    updateJlptLevel(next)
      .catch(() => {
        if (levelSeq.current !== seq) return;
        setLevel(prevLevel);
        setLevelError("Couldn't save — try again.");
      })
      .finally(() => { levelPending.current--; });
  }

  // Arrow keys move the choice, as in a native radio group.
  function onLevelKey(e: React.KeyboardEvent, current: JlptLevel) {
    const i = LEVELS.indexOf(current);
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (step === 0) return;
    e.preventDefault();
    const next = LEVELS[Math.min(LEVELS.length - 1, Math.max(0, i + step))]!;
    chooseLevel(next);
    (e.currentTarget.parentElement?.querySelector(`[data-level="${next}"]`) as HTMLElement | null)?.focus();
  }

  return (
    <main className="screen screen--flush settings">
      <header className="topbar">
        <button type="button" className="topbar__back" onClick={onBack} aria-label="Back to Today">
          <IconChevron className="topbar__back-chev" /> Today
        </button>
        <h1 className="topbar__title" style={{ fontSize: 17 }}>Settings</h1>
        <span style={{ width: 44 }} />
      </header>

      <div className="settings__section">
        <h2 className="settings__section-title">Account</h2>
        <div className="settings__list">
          <div className="settings__row">
            <span className="settings__row-label">AI key</span>
            {keyConfigured === null ? (
              <span className="muted">Checking…</span>
            ) : keyConfigured ? (
              <span className="settings__pill settings__pill--ok">✓ Configured</span>
            ) : (
              <span className="settings__pill settings__pill--err">✗ Not set</span>
            )}
          </div>
        </div>
      </div>

      <div className="settings__section">
        <h2 className="settings__section-title">Practice</h2>
        <div className="settings__list">
          <div className="settings__row settings__row--column">
            <span className="settings__row-label" id="my-level-label">
              My level
              <span className="settings__row-hint">
                The JLPT level a chat partner keeps to.
              </span>
              {levelError && <span className="settings__row-hint" role="alert">{levelError}</span>}
            </span>
            {level === null ? (
              <span className="muted">Checking…</span>
            ) : (
              <div className="settings__segmented" role="radiogroup" aria-labelledby="my-level-label">
                {LEVELS.map((l) => (
                  <button
                    key={l} type="button" role="radio" data-level={l}
                    className="settings__segment"
                    aria-checked={l === level}
                    tabIndex={l === level ? 0 : -1}
                    onClick={() => chooseLevel(l)}
                    onKeyDown={(e) => onLevelKey(e, l)}
                  >{l}</button>
                ))}
              </div>
            )}
          </div>
          <div className="settings__row settings__row--stacked">
            <span className="settings__row-label">
              Daily review target
              <span className="settings__row-hint">
                Cards per day before you're done. Steps of 10.
              </span>
              {targetError && <span className="settings__row-hint" role="alert">{targetError}</span>}
            </span>
            {target === null ? (
              <span className="muted">Checking…</span>
            ) : (
              <div className="settings__stepper">
                <button
                  type="button" className="settings__stepper-btn"
                  onClick={() => stepTarget(-10)} disabled={target <= 10}
                  aria-label="Decrease daily review target"
                >−</button>
                <span className="settings__stepper-value" aria-live="polite">{target}</span>
                <button
                  type="button" className="settings__stepper-btn"
                  onClick={() => stepTarget(10)} disabled={target >= 100}
                  aria-label="Increase daily review target"
                >+</button>
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="settings__section">
        <h2 className="settings__section-title">Recent generations</h2>
        {generations.length === 0 ? (
          <p className="settings__empty">No generations yet. Generate cards from Today.</p>
        ) : (
          <div className="settings__gens-list">
            {generations.map((g) => {
              const statusGlyph = g.status === "failed" ? "✗" : g.status === "partial" ? "◐" : "✓";
              return (
                <div key={g.id} className="settings__gen-item">
                  <div>
                    <div className="settings__gen-item-date">{formatDate(g.requested_at)}</div>
                    <div className="settings__gen-item-meta">
                      {g.skill} · {g.count_inserted} cards · ${g.cost_usd.toFixed(2)}
                    </div>
                  </div>
                  <span className={`settings__gen-item-status is-${g.status}`} aria-hidden>{statusGlyph}</span>
                  <span className="settings__gen-item-meta" aria-label={`status ${g.status}`}>{g.status}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <button type="button" className="settings__signout" onClick={signOut}>Sign out</button>
    </main>
  );
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
