import { Router, type Response } from "express";
import { z } from "zod";
import { SendChatMessageRequest, StartChatRequest } from "@nihongo/shared";
import {
  endChat, getActiveChat, getChatHome, getChatView, getHint, sendMessage, startChat, translateMessage,
  type ChatError,
} from "../services/chat.js";

// Live chat (ASC-224). All the logic is in services/chat.ts.
export const chatRouter = Router();

const ChatId = z.string().uuid();
const MessageId = z.coerce.number().int().positive();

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
