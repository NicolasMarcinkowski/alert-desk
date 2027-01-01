import { gatewayHealth } from "@/lib/plans/real-quotes-job";
import { paperHealth } from "@/lib/paper/queries";
import { prisma } from "@/lib/db/client";
import { validateAuthToken, unauthorized } from "@/lib/api/validation";
import { engineStatus } from "@/lib/engine/runtime";
import { getHealthSnapshot } from "@/lib/ops/health";
import { specialistsHealth } from "@/lib/specialists/queries";

export async function GET(request: Request) {
  if (!validateAuthToken(request, "ADMIN_TOKEN")) return unauthorized();

  try {
    const [accounts, executions, positions, roundTrips, lastRun] =
      await Promise.all([
        prisma.brokerAccount.count(),
        prisma.execution.count(),
        prisma.position.count(),
        prisma.roundTrip.count(),
        prisma.syncRun.findFirst({
          orderBy: { startedAt: "desc" },
          select: { status: true, kind: true, startedAt: true, finishedAt: true },
        }),
      ]);

    return Response.json({
      ok: true,
      db: "up",
      counts: { accounts, executions, positions, roundTrips },
      lastSyncRun: lastRun,
      engine: engineStatus(),
      // Crons NAS, Yahoo, chaîne d'options, bougies 5 min, issues de signaux
      ops: await getHealthSnapshot(),
      ideaTracking: await prisma.ideaTracking.groupBy({
        by: ["version", "origin", "state", "optionState"], _count: true,
      }).catch(() => null),
      discordEditsPending: await prisma.discordNotice.count({where:{editPending:true}}).catch(()=>null),
      radarWatches: await prisma.radarWatch.groupBy({
        by:["outcome"], _count:true, where:{started:{gte:new Date(Date.now()-86400000)}},
      }).catch(()=>null),
      discordFollow: await prisma.discordNotice.groupBy({
        by:["stage","status"], _count:true, where:{createdAt:{gte:new Date(Date.now()-86400000)}},
      }).catch(()=>null),
      paper: await paperHealth().catch(() => null),
      gateway: await gatewayHealth().catch(() => null),
      // Pilote des spécialistes par titre : interrupteurs et tâches des dernières 24 h, sans dossier ni avis
      specialists: await specialistsHealth().catch(() => null),
    });
  } catch (e) {
    return Response.json(
      { ok: false, error: e instanceof Error ? e.message : String(e) },
      { status: 500 }
    );
  }
}
