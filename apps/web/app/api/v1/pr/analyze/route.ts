import { getTraceProfile, savePrCheck } from '@marginproof/db';
import { analyzeDiff, parseConfig, profileFromConfig } from '@marginproof/pr-bot';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAdminSameOrigin } from '@/lib/admin-auth';
import { db } from '@/lib/data';
import { clientIp, LIMITS, rateLimit, readJson } from '@/lib/http';

export const runtime = 'nodejs';

const Body = z.object({
  diff: z.string().min(1).max(5_000_000),
  service: z.string().min(1).max(64),
  config: z.string().max(20_000).optional(),
  labels: z.array(z.string().max(64)).max(50).optional(),
  save: z
    .object({
      repo: z.string().max(200),
      pr_number: z.number().int().min(1),
      title: z.string().max(300).optional(),
    })
    .optional(),
});

/** POST /v1/pr/analyze — PR diff 분석(봇·CLI·화면 공통). 실측 프로파일 우선, 없으면 config의 수동 프로파일 */
export async function POST(req: Request) {
  const limited = rateLimit('pr-analyze', clientIp(req), LIMITS.prAnalyze.perMinute);
  if (limited) return limited.res;
  const read = await readJson(req, LIMITS.prAnalyze.maxBytes);
  if (!read.ok) return read.res;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues }, { status: 400 });
  const b = parsed.data;
  // 분석 자체는 공개 데모 기능이지만, 결과를 저장하는 요청은 관리자만 한다.
  if (b.save) {
    const denied = requireAdminSameOrigin(req);
    if (denied) return denied;
  }
  const d = await db();
  const config = parseConfig(b.config ?? `service: ${b.service}\n`);
  config.service = b.service;
  const profile = (await getTraceProfile(d, b.service)) ?? profileFromConfig(config);
  if (!profile)
    return NextResponse.json(
      { error: `서비스 ${b.service}의 실측 프로파일이 없고 config.profile도 없습니다` },
      { status: 404 },
    );
  const t0 = Date.now();
  const r = analyzeDiff({ diff: b.diff, profile, config, labels: b.labels });
  let id: number | null = null;
  if (b.save)
    id = await savePrCheck(d, r, { repo: b.save.repo, prNumber: b.save.pr_number, title: b.save.title });
  return NextResponse.json({
    id,
    ms: Date.now() - t0,
    profile,
    files: r.files.map((f) => f.path),
    detections: r.detections,
    prediction: r.prediction,
    gate: r.gate,
    comment: r.comment,
  });
}
