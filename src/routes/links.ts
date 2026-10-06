import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { identifyLink } from "../services/link-identification.js";
import { resolveUser } from "../utils/identity.js";

const identifySchema = z.object({ sourceUrl: z.string().min(1).max(2_000) });

export async function registerLinkRoutes(app: FastifyInstance) {
  app.post("/links/identify", async request => {
    await resolveUser(request);
    return identifyLink(identifySchema.parse(request.body).sourceUrl);
  });
}
