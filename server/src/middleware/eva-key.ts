import type { Request, Response, NextFunction, RequestHandler } from "express";
import { timingSafeEqual } from "node:crypto";
import { AttemptLimiter, clientKey } from "./attempt-limiter.js";

// Bearer-key gate for /api/eva/* — the read-only feed hermes polls. It sits
// beside the passcode middleware, not inside it: the key opens only these
// routes, and the passcode never opens them. Closed by default: with no key
// configured every request gets 503, never a fall-open.
export function evaKeyMiddleware(
  expected: string | undefined,
  limiter: AttemptLimiter = new AttemptLimiter(),
): RequestHandler {
  const expectedBuf = expected ? Buffer.from(expected, "utf8") : null;
  return (req: Request, res: Response, next: NextFunction) => {
    if (!expectedBuf) {
      res.status(503).json({ error: "eva feed not configured", code: "EVA_DISABLED" });
      return;
    }
    const who = clientKey(req);
    const wait = limiter.retryAfter(who);
    if (wait > 0) {
      res.setHeader("Retry-After", String(wait));
      res.status(429).json({ error: "too many wrong eva keys; try again later", code: "AUTH_LOCKED" });
      return;
    }
    const header = req.headers.authorization;
    const match = typeof header === "string" ? /^Bearer (.+)$/.exec(header) : null;
    if (!match) {
      res.status(401).json({ error: "missing eva key", code: "AUTH_MISSING" });
      return;
    }
    const providedBuf = Buffer.from(match[1]!, "utf8");
    if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
      limiter.fail(who);
      res.status(401).json({ error: "wrong eva key", code: "AUTH_WRONG" });
      return;
    }
    limiter.succeed(who);
    next();
  };
}
