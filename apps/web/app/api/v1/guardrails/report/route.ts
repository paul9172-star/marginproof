import { getWorkspaceDb, ingestEvents, withTenant } from '@marginproof/db';
import { NextResponse } from 'next/server';
import { demoOverlayEnabled, machineWritableDb } from '@/lib/data';
import { apiKeyOf, clientIp, LIMITS, rateLimit, readJson, resolveIngestKey } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /v1/guardrails/report — 프록시 post-call 보고(실제 토큰 사용량 ingest).
 *
 * 요청: { user_ref(64자 hex), service, model, input_tokens, output_tokens, provider? }
 * 기존 수집 파이프라인(ingestEvents, Zero-Payload 스키마)을 그대로 쓴다.
 *
 * 인증(수집 API와 같은 규칙):
 *  - x-api-key가 있으면 확인한다. mp_live_…면 그 워크스페이스에, 개발 키면
 *    sandbox에 쓴다. 틀린 키는 401.
 *  - 키가 없으면 데모 오버레이가 켜진 공개 데모 배포에서만 방문자 세션
 *    복사본(쿠키 없는 기계 호출은 공유 sandbox 복사본)에 쓴다.
 *    그 밖의 배포(PostgreSQL·로컬)에서는 실제 DB에 무인증으로 쌓이지 않게 401.
 */
export async function POST(req: Request) {
  // 기계 연동이라 출처 검사는 하지 않지만, JSON Content-Type은 강제한다.
  // 키 조회(DB) 전에 IP 선행 제한 — 틀린 키 홍수가 매번 DB를 두드리지 않게.
  const preLimited = await rateLimit('guardrail-report-ip', clientIp(req), LIMITS.ingest.ipPerMinute);
  if (preLimited) return preLimited.res;
  const key = apiKeyOf(req);
  const target = key ? await resolveIngestKey(key) : null;
  if (key && !target) return NextResponse.json({ error: 'invalid api key' }, { status: 401 });
  if (!key && !demoOverlayEnabled()) {
    return NextResponse.json(
      {
        error: 'x-api-key가 필요합니다(공개 데모 배포에서만 키 없이 보고할 수 있습니다)',
        code: 'api_key_required',
      },
      { status: 401 },
    );
  }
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
  const tenant = target?.kind === 'workspace' ? target.tenantId : 'sandbox';
  const note =
    target?.kind === 'workspace'
      ? '워크스페이스에 저장됩니다. overview 숫자에 반영됩니다.'
      : key
        ? 'sandbox 테넌트에 저장됩니다. 데모 마진 조회에는 반영되지 않습니다.'
        : '공개 데모의 방문자 세션 복사본(sandbox)에 저장됩니다. 일정 시간 뒤 지워집니다.';
  try {
    const r =
      target?.kind === 'workspace'
        ? await ingestEvents(withTenant(await getWorkspaceDb(), target.tenantId), [event], target.tenantId)
        : await ingestEvents(await machineWritableDb(req), [event]);
    return NextResponse.json({
      persisted: r.accepted > 0,
      tenant,
      accepted: r.accepted,
      duplicates: r.duplicates,
      rejected: r.rejected,
      note,
    });
  } catch (e) {
    return NextResponse.json({
      persisted: false,
      tenant,
      reason: 'read_only_or_unavailable',
      detail: (e as Error).message,
      note: '저장에 실패했습니다. DATABASE_URL(PostgreSQL) 배포에서는 원본에 저장됩니다.',
    });
  }
}
