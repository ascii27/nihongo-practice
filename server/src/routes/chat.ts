import { Router, type Response } from "express";
import { z } from "zod";
import { SendChatMessageRequest, StartChatRequest } from "@nihongo/shared";
import { actOnStudyArea, addMissingWord } from "../services/chat-study.js";
import {
  analyzeChat, endChat, getActiveChat, getChatHome, getChatView, getHint, sendMessage, startChat, translateMessage,
  type ChatError,
} from "../services/chat.js";

// Live chat (ASC-224). All the logic is in services/chat.ts.
export const chatRouter = Router();

const ChatId = z.string().uuid();
const MessageId = z.coerce.number().int().positive();
const Index = z.coerce.number().int().min(0).max(100);
const AreaAction = z.enum(["card", "lesson", "dismiss"]);

function fail(res: Response, e: ChatError): void {
  const { ok: _ok, status, ...body } = e;
  res.status(status).json(body);
}

function notFound(res: Response): void {
  res.status(404).json({ error: "chat not found", code: "CHAT_NOT_FOUND" });
}

chatRouter.get("/home", async (_req, res) => {
  res.json(await getChatHome());
});

chatRouter.get("/active", async (_req, res) => {
  res.json({ chat: await getActiveChat() });
});

chatRouter.post("/", async (req, res) => {
  const parsed = StartChatRequest.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid body", code: "BAD_BODY", issues: parsed.error.issues });
    return;
  }
  const r = await startChat(parsed.data.scenario);
  if (!r.ok) return fail(res, r);
  res.status(201).json({ chat: r.chat });
});

chatRouter.get("/:id", async (req, res) => {
  if (!ChatId.safeParse(req.params.id).success) return notFound(res);
  const chat = await getChatView(req.params.id);
  if (!chat) return notFound(res);
  res.json({ chat });
});

chatRouter.post("/:id/messages", async (req, res) => {
  if (!ChatId.safeParse(req.params.id).success) return notFound(res);
  const parsed = SendChatMessageRequest.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid body", code: "BAD_BODY", issues: parsed.error.issues });
    return;
  }
  const r = await sendMessage(req.params.id, parsed.data);
  if (!r.ok) return fail(res, r);
  const { ok: _ok, ...body } = r;
  res.json(body);
});

chatRouter.post("/:id/hint", async (req, res) => {
  if (!ChatId.safeParse(req.params.id).success) return notFound(res);
  const r = await getHint(req.params.id);
  if (!r.ok) return fail(res, r);
  res.json({ suggestions: r.suggestions });
});

chatRouter.post("/:id/messages/:messageId/translate", async (req, res) => {
  const mid = MessageId.safeParse(req.params.messageId);
  if (!ChatId.safeParse(req.params.id).success || !mid.success) return notFound(res);
  const r = await translateMessage(req.params.id, mid.data);
  if (!r.ok) return fail(res, r);
  res.json({ message_id: r.message_id, english: r.english });
});

chatRouter.post("/:id/end", async (req, res) => {
  if (!ChatId.safeParse(req.params.id).success) return notFound(res);
  const r = await endChat(req.params.id);
  if (!r.ok) return fail(res, r);
  const { ok: _ok, ...body } = r;
  res.json(body);
});

// Retry a failed or stuck analysis; it runs in the background.
chatRouter.post("/:id/analyze", async (req, res) => {
  if (!ChatId.safeParse(req.params.id).success) return notFound(res);
  const r = await analyzeChat(req.params.id);
  if (!r.ok) return fail(res, r);
  res.status(202).json({ analysis: r.analysis });
});

// A study area becomes a grammar card or a lesson, or is dismissed.
chatRouter.post("/:id/study-areas/:position/:action", async (req, res) => {
  const pos = Index.safeParse(req.params.position);
  const action = AreaAction.safeParse(req.params.action);
  if (!ChatId.safeParse(req.params.id).success || !pos.success || !action.success) {
    res.status(404).json({ error: "suggestion not found", code: "STUDY_AREA_NOT_FOUND" });
    return;
  }
  const r = await actOnStudyArea(req.params.id, pos.data, action.data);
  if (!r.ok) return fail(res, r);
  res.json({ study_area: r.study_area });
});

// A word the learner was missing becomes a vocab card.
chatRouter.post("/:id/words/:index", async (req, res) => {
  const index = Index.safeParse(req.params.index);
  if (!ChatId.safeParse(req.params.id).success || !index.success) return notFound(res);
  const r = await addMissingWord(req.params.id, index.data);
  if (!r.ok) return fail(res, r);
  res.status(201).json({ item_id: r.item_id });
});
