import { Router } from "express";
import { EvaChangesQuery } from "@nihongo/shared";
import { readChanges } from "../services/eva-feed.js";

// Mounted at /api/eva behind evaKeyMiddleware (not the passcode).
export const evaRouter = Router();

evaRouter.get("/changes", async (req, res) => {
  const parsed = EvaChangesQuery.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid query", code: "BAD_QUERY" });
    return;
  }
  res.json(await readChanges(parsed.data.after, parsed.data.limit));
});
