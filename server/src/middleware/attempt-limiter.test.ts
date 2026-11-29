import { describe, it, expect } from "vitest";
import express from "express";
import request from "supertest";
import { AttemptLimiter } from "./attempt-limiter.js";
import { passcodeMiddleware } from "./passcode.js";
import { evaKeyMiddleware } from "./eva-key.js";

describe("AttemptLimiter", () => {
  function clock() {
    let t = 1_000_000;
    return { now: () => t, advance: (ms: number) => { t += ms; } };
  }

  it("locks a key out after maxFailures inside the window, then lets it back", () => {
    const c = clock();
    const l = new AttemptLimiter({ maxFailures: 3, windowMs: 60_000, lockoutMs: 120_000, now: c.now });
    l.fail("a"); l.fail("a");
    expect(l.retryAfter("a")).toBe(0);
    l.fail("a");
    expect(l.retryAfter("a")).toBe(120);
    expect(l.retryAfter("b")).toBe(0); // other clients unaffected
    c.advance(120_000);
    expect(l.retryAfter("a")).toBe(0);
  });

  it("forgets failures older than the window", () => {
    const c = clock();
    const l = new AttemptLimiter({ maxFailures: 3, windowMs: 60_000, now: c.now });
    l.fail("a"); l.fail("a");
    c.advance(61_000);
    l.fail("a");
    expect(l.retryAfter("a")).toBe(0);
  });

  it("a success clears the count", () => {
    const l = new AttemptLimiter({ maxFailures: 3 });
    l.fail("a"); l.fail("a");
    l.succeed("a");
    l.fail("a"); l.fail("a");
    expect(l.retryAfter("a")).toBe(0);
  });
});

describe("passcode + eva key lockout over HTTP", () => {
  const PASS = "right-passcode";
  const KEY = "right-eva-key-0123456789";
  function app() {
    const a = express();
    a.use("/api/eva", evaKeyMiddleware(KEY, new AttemptLimiter({ maxFailures: 3 })), (_req, res) => { res.json({ ok: true }); });
    a.use("/api", passcodeMiddleware(PASS, new AttemptLimiter({ maxFailures: 3 })));
    a.get("/api/x", (_req, res) => { res.json({ ok: true }); });
    return a;
  }

  it("429s every passcode check once locked — even the right one — with Retry-After", async () => {
    const a = app();
    for (let i = 0; i < 3; i++) await request(a).get("/api/x").set("X-Passcode", "guess").expect(401);
    const locked = await request(a).get("/api/x").set("X-Passcode", PASS);
    expect(locked.status).toBe(429);
    expect(locked.body.code).toBe("AUTH_LOCKED");
    expect(Number(locked.headers["retry-after"])).toBeGreaterThan(0);
  });

  it("does not count requests with no passcode at all", async () => {
    const a = app();
    for (let i = 0; i < 5; i++) await request(a).get("/api/x").expect(401);
    await request(a).get("/api/x").set("X-Passcode", PASS).expect(200);
  });

  it("locks out wrong eva keys too, separately from the passcode", async () => {
    const a = app();
    for (let i = 0; i < 3; i++) await request(a).get("/api/eva").set("Authorization", "Bearer nope-nope-nope-nope").expect(401);
    await request(a).get("/api/eva").set("Authorization", `Bearer ${KEY}`).expect(429);
    await request(a).get("/api/x").set("X-Passcode", PASS).expect(200);
  });
});
