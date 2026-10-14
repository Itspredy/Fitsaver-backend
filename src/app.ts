import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import Fastify from "fastify";
import * as Sentry from "@sentry/node";
import { ZodError } from "zod";
import { config } from "./config.js";
import { AppError, toAppFailure, toErrorMessage } from "./utils/errors.js";
import { registerHealthRoutes } from "./routes/health.js";
import { registerImportRoutes } from "./routes/imports.js";
import { registerLinkRoutes } from "./routes/links.js";
import { registerRoutineRoutes } from "./routes/routines.js";
import { registerWorkoutLogRoutes } from "./routes/workout-logs.js";
import { registerProfileRoutes } from "./routes/profile.js";

if (config.SENTRY_DSN) {
  Sentry.init({ dsn: config.SENTRY_DSN, environment: config.NODE_ENV });
}

export async function buildApp() {
  const app = Fastify({
    logger:
      config.NODE_ENV === "test"
        ? false
        : { level: config.NODE_ENV === "production" ? "info" : "debug" }
  });

  await app.register(cors, { origin: true });
  await app.register(rateLimit, {
    max: 120,
    timeWindow: "1 minute"
  });

  app.setErrorHandler((error, request, reply) => {
    if (config.SENTRY_DSN) {
      Sentry.captureException(error);
    }

    if (error instanceof AppError) {
      const failure = toAppFailure(error);
      return reply.status(error.statusCode).send({
        error: {
          code: failure.code,
          message: failure.message
        }
      });
    }

    if (error instanceof ZodError) {
      return reply.status(400).send({
        error: {
          code: "VALIDATION_ERROR",
          message: "Request validation failed.",
          issues: error.issues
        }
      });
    }

    request.log.error({ err: error }, "Unhandled request error");

    return reply.status(500).send({
      error: {
        code: "INTERNAL_ERROR",
        message: config.NODE_ENV === "production" ? "An unexpected error occurred." : toErrorMessage(error)
      }
    });
  });

  await registerHealthRoutes(app);
  await registerLinkRoutes(app);
  await registerImportRoutes(app);
  await registerRoutineRoutes(app);
  await registerWorkoutLogRoutes(app);
  await registerProfileRoutes(app);

  return app;
}

