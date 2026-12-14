import { ingestEvents } from '@marginproof/db';
import { NextResponse } from 'next/server';
import { db } from '@/lib/data';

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
 *  - 읽기 전용 배포(Vercel SQLite 동봉)에서는 저장이 실패하므로 persisted:false로
 *    돌려준다. 판단(check)은 읽기만으로 동작한다.
 */
export async function POST(req: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: 'JSON 본문이 필요합니다' }, { status: 400 });
  }
  const event = {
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
    const r = await ingestEvents(await db(), [event]);
    return NextResponse.json({
      persisted: r.accepted > 0,
      tenant: 'sandbox',
      accepted: r.accepted,
      rejected: r.rejected,
      note: 'sandbox 테넌트에 저장됩니다. 데모 마진 조회에는 반영되지 않습니다.',
    });
  } catch (e) {
    return NextResponse.json({
      persisted: false,
      reason: 'read_only_or_unavailable',
      detail: (e as Error).message,
      note: '읽기 전용 배포에서는 post-call 저장이 안 됩니다. DATABASE_URL(PostgreSQL) 배포에서 동작합니다.',
    });
  }
}
