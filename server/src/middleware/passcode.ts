import type { Request, Response, NextFunction, RequestHandler } from "express";
import { timingSafeEqual } from "node:crypto";
import { AttemptLimiter, clientKey } from "./attempt-limiter.js";

export function passcodeMiddleware(expected: string, limiter: AttemptLimiter = new AttemptLimiter()): RequestHandler {
  const expectedBuf = Buffer.from(expected, "utf8");
  return (req: Request, res: Response, next: NextFunction) => {
    const who = clientKey(req);
    const wait = limiter.retryAfter(who);
    if (wait > 0) {
      res.setHeader("Retry-After", String(wait));
      res.status(429).json({ error: "too many wrong passcodes; try again later", code: "AUTH_LOCKED" });
      return;
    }
    const provided = req.headers["x-passcode"];
    if (typeof provided !== "string") {
      res.status(401).json({ error: "missing passcode", code: "AUTH_MISSING" });
      return;
    }
    const providedBuf = Buffer.from(provided, "utf8");
    if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
      limiter.fail(who);
      res.status(401).json({ error: "wrong passcode", code: "AUTH_WRONG" });
      return;
    }
    limiter.succeed(who);
    next();
  };
}
