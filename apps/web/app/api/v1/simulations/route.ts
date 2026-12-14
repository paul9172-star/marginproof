import { simulate } from '@marginproof/core';
import { getSimulatorBase } from '@marginproof/db';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireSameOrigin } from '@/lib/csrf';
import { db } from '@/lib/data';
import { clientIp, LIMITS, rateLimit, readJson } from '@/lib/http';

export const runtime = 'nodejs';

const Body = z.object({
  service: z.string().min(1),
  target_model: z.string().optional(),
  switch_pct: z.number().min(0).max(100).default(0),
  cache_hit_pct: z.number().min(0).max(100).default(0),
});

/** POST /v1/simulations — 화면 시뮬레이터와 같은 core.simulate 계산(1단계는 저장하지 않음) */
export async function POST(req: Request) {
  const denied = requireSameOrigin(req);
  if (denied) return denied;
  const limited = await rateLimit('write', clientIp(req), LIMITS.write.perMinute * 5);
  if (limited) return limited.res;
  const read = await readJson(req, LIMITS.write.maxBytes);
  if (!read.ok) return read.res;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues }, { status: 400 });
  const b = await getSimulatorBase(await db(), parsed.data.service);
  if (!b) return NextResponse.json({ error: 'service not found or no sample' }, { status: 404 });
  const target = parsed.data.target_model ?? b.targetModel;
  const cand = b.candidates.find((c) => c.model === target);
  const ratio = target === b.targetModel ? b.targetPriceRatio : cand?.ratio;
  if (!ratio) return NextResponse.json({ error: `unknown target model: ${target}` }, { status: 400 });
  const r = simulate(
    {
      beforeMonthlyMicros: b.beforeMonthlyMicros,
      monthlyTraces: b.monthlyTraces,
      targetPriceRatio: ratio,
      embeddingMicrosPerTrace: b.embeddingMicrosPerTrace,
      qualityBaseline: b.eval?.baseline ?? null,
      qualityCandidate: target === b.targetModel ? (b.eval?.candidate ?? null) : null,
      usdKrw: b.usdKrw,
    },
    { switchPct: parsed.data.switch_pct / 100, cacheHitRate: parsed.data.cache_hit_pct / 100 },
  );
  return NextResponse.json({
    service: b.service.slug,
    from: b.service.model,
    to: target,
    ...r,
    assumptions: ['tokens_equal±15%', 'retry_unchanged'],
  });
}
