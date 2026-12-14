import { getTraceProfile, savePrCheck } from '@marginproof/db';
import { analyzeDiff, parseConfig, profileFromConfig } from '@marginproof/pr-bot';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireSameOrigin } from '@/lib/csrf';
import { db, demoCopyLimitResponse, requireDemoWriteAccess, writableDb } from '@/lib/data';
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
  // 화면·CLI 공통 API라 Origin 없는 기계 호출은 받되, 다른 출처 브라우저 요청은 막는다.
  const denied = requireSameOrigin(req);
  if (denied) return denied;
  const limited = await rateLimit('pr-analyze', clientIp(req), LIMITS.prAnalyze.perMinute);
  if (limited) return limited.res;
  const read = await readJson(req, LIMITS.prAnalyze.maxBytes);
  if (!read.ok) return read.res;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues }, { status: 400 });
  const b = parsed.data;
  // 분석 자체는 공개 데모 기능이다. 저장(save)은 관리자만 하되, 데모 오버레이에서는
  // 방문자 본인의 임시 복사본에만 쓰므로 로그인 없이 허용한다.
  if (b.save) {
    const denied = await requireDemoWriteAccess(req);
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
  let saveNote: string | null = null;
  if (b.save) {
    try {
      id = await savePrCheck(await writableDb(req), r, {
        repo: b.save.repo,
        prNumber: b.save.pr_number,
        title: b.save.title,
      });
    } catch (e) {
      // 복사본 생성 제한이면 분석 결과는 그대로 주고 저장만 건너뛴다(안내 포함)
      if (!demoCopyLimitResponse(e)) throw e;
      saveNote = (e as Error).message;
    }
  }
  return NextResponse.json({
    id,
    ...(saveNote ? { saveNote } : {}),
    ms: Date.now() - t0,
    profile,
    files: r.files.map((f) => f.path),
    detections: r.detections,
    prediction: r.prediction,
    gate: r.gate,
    comment: r.comment,
  });
}
