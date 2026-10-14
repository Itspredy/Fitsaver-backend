import "dotenv/config";
import { z } from "zod";

export const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  RAPIDAPI_KEY: z.string().optional(),
  RAPIDAPI_HOST: z.string().default("social-download-all-in-one.p.rapidapi.com"),
  RAPIDAPI_BASE_URL: z.string().url().default("https://social-download-all-in-one.p.rapidapi.com"),
  APIFY_TOKEN: z.string().optional(),
  APIFY_SLIDESHOW_ACTOR: z.literal("RcVgGhXSPD44RCkEb").default("RcVgGhXSPD44RCkEb"),
  MAX_SLIDESHOW_BYTES: z.coerce.number().int().positive().default(104_857_600),
  MAX_SLIDE_BYTES: z.coerce.number().int().positive().default(15_728_640),
  GROQ_API_KEY: z.string().optional(),
  GROQ_TRANSCRIPTION_MODEL: z.string().default("whisper-large-v3-turbo"),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().min(1).default("gemini-3.7-flash"),
  GEMINI_FALLBACK_MODEL: z.string().min(1).default("gemini-3.5-flash-lite"),
  SENTRY_DSN: z.string().optional(),
  // Operational transfer guard, separate from the 10/day and 100/month import quotas.
  MAX_MEDIA_TRANSFER_BYTES: z.coerce.number().int().positive().default(536_870_912),
  MAX_VIDEO_SECONDS: z.coerce.number().int().positive().default(90),
  FRAME_SAMPLE_SECONDS: z.coerce.number().int().positive().default(3),
  DAILY_IMPORT_LIMIT: z.coerce.number().int().positive().default(10),
  MONTHLY_IMPORT_LIMIT: z.coerce.number().int().positive().default(100)
});

export const config = envSchema.parse(process.env);

export type AppConfig = typeof config;
