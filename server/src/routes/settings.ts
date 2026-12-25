import { Router } from "express";
import { JlptLevel, UpdateSettingsRequest, type UpdateSettingsResponse } from "@nihongo/shared";
import { pool } from "../db/pool.js";
import { DEFAULT_TARGET } from "../services/daily-budget.js";

export const settingsRouter = Router();

async function readSettings(): Promise<UpdateSettingsResponse> {
  const r = await pool.query<{ daily_review_target: number; jlpt_level: string }>(
    `SELECT daily_review_target, jlpt_level FROM app_settings LIMIT 1`,
  );
  const row = r.rows[0];
  return {
    daily_review_target: row?.daily_review_target ?? DEFAULT_TARGET,
    jlpt_level: JlptLevel.catch("N5").parse(row?.jlpt_level),
  };
}

settingsRouter.get("/status", async (_req, res) => {
  const key = process.env.ANTHROPIC_API_KEY ?? "";
  res.json({ ai_key_configured: key.trim().length > 0, ...(await readSettings()) });
});

// Saves only the fields the body carries: COALESCE keeps the stored value for
// any field left out, so saving the level never touches the daily target.
settingsRouter.patch("/", async (req, res) => {
  const parsed = UpdateSettingsRequest.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "send daily_review_target (a multiple of 10 between 10 and 100) and/or jlpt_level (N5 to N1)",
      code: "INVALID_SETTINGS",
    });
    return;
  }
  const { daily_review_target, jlpt_level } = parsed.data;
  await pool.query(
    `UPDATE app_settings
        SET daily_review_target = COALESCE($1, daily_review_target),
            jlpt_level          = COALESCE($2, jlpt_level),
            updated_at          = now()`,
    [daily_review_target ?? null, jlpt_level ?? null],
  );
  res.json(await readSettings());
});
