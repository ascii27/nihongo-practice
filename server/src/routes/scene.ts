import { Router } from "express";
import { z } from "zod";
import { SceneAttemptRequest } from "@nihongo/shared";
import { getTodayScene, recordAttempt, retryScene } from "../services/scene.js";
import { resolveTz } from "../services/tz.js";

// The Daily Scene (ASC-172). GET /today generates the day's scene on first
// request (answering `preparing` meanwhile); the client polls it.
export const sceneRouter = Router();

const SceneId = z.string().uuid();

sceneRouter.get("/today", async (req, res) => {
  res.json(await getTodayScene(resolveTz(req.query.tz)));
});

sceneRouter.post("/:id/retry", async (req, res) => {
  if (!SceneId.safeParse(req.params.id).success) {
    res.status(404).json({ error: "scene not found", code: "SCENE_NOT_FOUND" });
    return;
  }
  if (!(await retryScene(req.params.id))) {
    res.status(409).json({ error: "only a failed scene can be retried", code: "SCENE_NOT_FAILED" });
    return;
  }
  res.json({ state: "preparing", scene_id: req.params.id });
});

sceneRouter.post("/:id/attempt", async (req, res) => {
  if (!SceneId.safeParse(req.params.id).success) {
    res.status(404).json({ error: "scene not found", code: "SCENE_NOT_FOUND" });
    return;
  }
  const parsed = SceneAttemptRequest.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid body", code: "BAD_BODY", issues: parsed.error.issues });
    return;
  }
  const r = await recordAttempt(req.params.id, parsed.data);
  if (!r.ok) {
    res.status(r.status).json({ error: r.error, code: r.code });
    return;
  }
  res.json({ progress: r.progress });
});
