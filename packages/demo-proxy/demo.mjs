/**
 * 가드레일 프록시 연동 시연 — 목(mock) 업스트림 기본값.
 *
 * 흐름(실제 LiteLLM 게이트웨이에서 콜백이 하는 일과 같은 순서):
 *   1. pre-call:  POST {MARGINPROOF_URL}/api/v1/guardrails/check 로 판단 요청
 *   2. 판단 적용: allow → 원래 모델, downgrade → 경량 모델, block → 429로 중단
 *   3. 업스트림 호출: 기본은 이 패키지의 목 서버. UPSTREAM_URL과 OPENAI_API_KEY를
 *      주면 실제 OpenAI(또는 LiteLLM 프록시)로 그대로 바뀐다.
 *   4. post-call: POST {MARGINPROOF_URL}/api/v1/guardrails/report 로 토큰 보고
 *
 * 정직 표기: 기본 실행은 목 업스트림 + 가상 데모 데이터(하루마켓, seed=42)다.
 * 실제 OpenAI 연동·실운영 수치가 아니다.
 *
 * 사용법:
 *   pnpm dev            # 다른 터미널에서 Marginproof 실행(기본 http://localhost:3000)
 *   pnpm --filter @marginproof/demo-proxy demo
 * 환경변수: MARGINPROOF_URL, MARGINPROOF_API_KEY, UPSTREAM_URL, OPENAI_API_KEY, DEMO_NORMAL_USER, DEMO_DEFICIT_USER
 *  - MARGINPROOF_API_KEY(mp_live_…)가 있으면 check·report에 x-api-key로 보낸다.
 *    키가 있으면 report가 워크스페이스에 저장되고, 없으면 공개 데모 배포에서만
 *    세션 복사본에 저장된다(그 밖의 배포는 401). check는 키 없이 부르면
 *    데모 데이터로 판단한다.
 */
import { startMockUpstream } from './mock-upstream.mjs';

const MP = process.env.MARGINPROOF_URL ?? 'http://localhost:3000';
const mpKey = process.env.MARGINPROOF_API_KEY?.trim();
const mpHeaders = { 'content-type': 'application/json', ...(mpKey ? { 'x-api-key': mpKey } : {}) };
const realKey = process.env.OPENAI_API_KEY?.trim();
const upstream = process.env.UPSTREAM_URL ?? (realKey ? 'https://api.openai.com' : null);
// 데모 데이터(seed=42) 기준: 정상 유저 / 적자 유저의 shortId
const NORMAL = process.env.DEMO_NORMAL_USER ?? '3184';
const DEFICIT = process.env.DEMO_DEFICIT_USER ?? '9515';

async function check(user, mode) {
  const r = await fetch(`${MP}/api/v1/guardrails/check`, {
    method: 'POST',
    headers: mpHeaders,
    body: JSON.stringify({ user_ref: user, service: 'resume', model: 'gpt-4o', mode }),
  });
  return { status: r.status, body: await r.json() };
}

async function callUpstream(base, model) {
  const r = await fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(realKey && base.includes('api.openai.com') ? { authorization: `Bearer ${realKey}` } : {}),
    },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: '시연용 요청' }] }),
  });
  return { status: r.status, body: await r.json() };
}

async function report(userRef, model, usage) {
  const r = await fetch(`${MP}/api/v1/guardrails/report`, {
    method: 'POST',
    headers: mpHeaders,
    body: JSON.stringify({
      user_ref: userRef,
      service: 'resume',
      model,
      input_tokens: usage?.prompt_tokens ?? 0,
      output_tokens: usage?.completion_tokens ?? 0,
    }),
  });
  return r.json();
}

async function scenario(label, user, mode, upstreamBase) {
  console.log(`\n── ${label} (user=${user}, mode=${mode})`);
  const c = await check(user, mode);
  console.log(
    `[pre-call] check → HTTP ${c.status} decision=${c.body.decision} margin=₩${c.body.margin_krw?.toLocaleString('ko-KR')}`,
  );
  if (c.body.decision === 'block') {
    console.log('[proxy] 하드캡 차단 — 업스트림 호출 없이 429 반환');
    return c.body.decision;
  }
  const model = c.body.decision === 'downgrade' ? c.body.model : 'gpt-4o';
  if (c.body.decision === 'downgrade') console.log(`[proxy] 자동 강등: ${c.body.from_model} → ${model}`);
  const up = await callUpstream(upstreamBase, model);
  console.log(
    `[upstream] ${up.body._mock ? '목 업스트림' : '실제 업스트림'} HTTP ${up.status} model=${up.body.model} tokens=${up.body.usage?.total_tokens}`,
  );
  const rep = await report(c.body.user_ref, model, up.body.usage);
  console.log(`[post-call] report → persisted=${rep.persisted} (${rep.note ?? rep.reason ?? ''})`);
  return c.body.decision;
}

let mockServer = null;
let upstreamBase = upstream;
if (!upstreamBase) {
  mockServer = await startMockUpstream(4010);
  upstreamBase = 'http://localhost:4010';
  console.log(
    '[demo] 목(mock) 업스트림 사용 — 실제 OpenAI 연동이 아닙니다. 실연동은 UPSTREAM_URL+OPENAI_API_KEY.',
  );
} else {
  console.log(`[demo] 실제 업스트림 사용: ${upstreamBase}`);
}
console.log(`[demo] Marginproof: ${MP} (데모 데이터는 가상 회사 하루마켓, seed=42)`);
console.log(
  mpKey
    ? '[demo] MARGINPROOF_API_KEY 있음 — report는 워크스페이스에 저장됩니다'
    : '[demo] MARGINPROOF_API_KEY 없음 — report는 공개 데모에서만 저장됩니다',
);

try {
  const a = await scenario('정상 유저 요청', NORMAL, 'downgrade', upstreamBase);
  const b = await scenario('적자 유저 요청 — 자동 강등', DEFICIT, 'downgrade', upstreamBase);
  const c = await scenario('적자 유저 요청 — 하드캡', DEFICIT, 'block', upstreamBase);
  const ok = a === 'allow' && b === 'downgrade' && c === 'block';
  console.log(`\n[demo] 결과: allow=${a} downgrade=${b} block=${c} → ${ok ? 'PASS' : 'FAIL'}`);
  process.exitCode = ok ? 0 : 1;
} finally {
  mockServer?.close();
}
