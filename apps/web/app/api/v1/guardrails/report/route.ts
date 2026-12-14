import { ingestEvents } from '@marginproof/db';
import { NextResponse } from 'next/server';
import { machineWritableDb } from '@/lib/data';
import { clientIp, LIMITS, rateLimit, readJson } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /v1/guardrails/report — 프록시 post-call 보고(실제 토큰 사용량 ingest).
 *
 * 요청: { user_ref(64자 hex), service, model, input_tokens, output_tokens, provider? }
 * 기존 수집 파이프라인(ingestEvents, Zero-Payload 스키마)을 그대로 쓴다.
 *
 * 정직 표기:
 *  - 저장 테넌트는 sandbox다. 데모(하루마켓) 마진 조회에는 반영되지 않는다.
 *    실데이터 반영은 워크스페이스 API 키로 POST /v1/ingest/events를 써야 한다.
 *  - 읽기 전용 배포(Vercel SQLite 동봉)에서는 방문자 세션의 임시 복사본에 저장한다
 *    (쿠키 없는 기계 호출은 공유 sandbox 복사본). 복사본은 일정 시간 뒤 지워진다.
 */
export async function POST(req: Request) {
  // 인증 없는 sandbox 쓰기라 IP 제한으로 무한 적재를 막는다
  const limited = rateLimit('guardrail-report-ip', clientIp(req), LIMITS.guardrail.ipPerMinute);
  if (limited) return limited.res;
  // 기계 연동이라 출처 검사는 하지 않지만, JSON Content-Type은 강제한다.
  const read = await readJson(req, LIMITS.write.maxBytes);
  if (!read.ok) return read.res;
  if (!read.value || typeof read.value !== 'object' || Array.isArray(read.value)) {
    return NextResponse.json({ error: 'JSON 본문이 필요합니다' }, { status: 400 });
  }
  const body = read.value as Record<string, unknown>;
  const event = {
    event_id: globalThis.crypto.randomUUID(),
    trace_id: `guardrail-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    service: typeof body.service === 'string' && body.service ? body.service : 'guardrail-demo',
    user_ref: body.user_ref,
    provider: typeof body.provider === 'string' ? body.provider : 'openai',
    model: body.model,
    input_tokens: body.input_tokens,
    output_tokens: body.output_tokens,
    started_at: new Date().toISOString(),
    status: 'ok',
  };
  try {
    const r = await ingestEvents(await machineWritableDb(req), [event]);
    return NextResponse.json({
      persisted: r.accepted > 0,
      tenant: 'sandbox',
      accepted: r.accepted,
      duplicates: r.duplicates,
      rejected: r.rejected,
      note: 'sandbox 테넌트에 저장됩니다. 데모 마진 조회에는 반영되지 않습니다.',
    });
  } catch (e) {
    return NextResponse.json({
      persisted: false,
      reason: 'read_only_or_unavailable',
      detail: (e as Error).message,
      note: '저장에 실패했습니다. DATABASE_URL(PostgreSQL) 배포에서는 원본에 저장됩니다.',
    });
  }
}
