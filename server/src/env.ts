import { z } from "zod";

const Env = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3001),
  PASSCODE: z.string().min(1, "PASSCODE is required"),
  DATABASE_URL: z.string().url(),
  OPENAI_API_KEY: z.string().optional(),
  AUDIO_DIR: z.string().default("./data/audio"),
  // Optional Hermes (hermes-jester) integration — progress events for Eva.
  // When either is unset the sender is a no-op. See services/hermes.ts.
  HERMES_BASE_URL: z.string().url().optional(),
  HERMES_WRITE_KEY: z.string().optional(),
  // Bearer key for the read-only Eva feed (GET /api/eva/changes), held by
  // hermes. Unset (or blank) ⇒ the /api/eva routes answer 503.
  NIHONGO_EVA_API_KEY: z.preprocess((v) => (v === "" ? undefined : v), z.string().min(16).optional()),
  // How many reverse proxies sit in front of Express (prod: exe.dev's HTTPS
  // proxy, then nginx = 2). Sets Express `trust proxy`, so req.ip is the real
  // client — the failed-passcode limiter counts per req.ip. 0 = trust none.
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(0),
});

export const env = Env.parse(process.env);
