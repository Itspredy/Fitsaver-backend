import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  RAPIDAPI_KEY: z.string().optional(),
  RAPIDAPI_HOST: z.string().default("social-download-all-in-one.p.rapidapi.com"),
  RAPIDAPI_BASE_URL: z.string().url().default("https://social-download-all-in-one.p.rapidapi.com"),
  GROQ_API_KEY: z.string().optional(),
  GROQ_TRANSCRIPTION_MODEL: z.string().default("whisper-large-v3-turbo"),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().default("gemini-3.6-flash"),
  SENTRY_DSN: z.string().optional(),
  MAX_VIDEO_BYTES: z.coerce.number().int().positive().default(104_857_600),
  MAX_VIDEO_SECONDS: z.coerce.number().int().positive().default(90),
  MAX_SELECTED_FRAMES: z.coerce.number().int().positive().default(20),
  DAILY_IMPORT_LIMIT: z.coerce.number().int().positive().default(10)
});

export const config = envSchema.parse(process.env);

export type AppConfig = typeof config;
