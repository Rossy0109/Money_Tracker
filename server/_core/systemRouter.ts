import { z } from "zod";
import { runHealthChecks } from "../healthChecks";
import {
  permissionProcedure,
  protectedProcedure,
  publicProcedure,
  router,
} from "./trpc";

/**
 * Public liveness probe response. Pinned to a strict schema: exactly
 * `{ ok: true, status: "ok" }` — no timestamps, identifiers, versions,
 * environment details, or any other sensitive fields, and no extra keys.
 */
const healthOutputSchema = z.strictObject({
  ok: z.literal(true),
  status: z.literal("ok"),
});

export const systemRouter = router({
  health: publicProcedure
    .input(
      z.object({
        timestamp: z.number().min(0, "timestamp cannot be negative"),
      })
    )
    .output(healthOutputSchema)
    .query(() => ({ ok: true, status: "ok" }) as const),

  /**
   * The report behind the System Health panel.
   *
   * Gated on `settings.view` — the same permission the sidebar entry uses, so
   * the menu can never promise a page the API refuses. The report is built for
   * the caller: pending backups and the project integrity rows are theirs, and
   * the global checks (storage targets, deployment) are configuration, not
   * user data.
   */
  healthReport: protectedProcedure
    .use(permissionProcedure.require("settings.view"))
    .query(({ ctx }) => runHealthChecks(ctx.user!.id)),

});
