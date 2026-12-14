/**
 * API 라우트 단위 테스트 — 서버 없이 라우트 함수에 Request를 직접 넣는다.
 * 정상 경로는 e2e가 보므로, 여기서는 잘못된 입력·경계값·보안 경로를 본다.
 */
import { createHmac } from 'node:crypto';
import { getDb } from '@marginproof/db';
import { describe, expect, it } from 'vitest';
import { POST as acceptance } from '@/app/api/v1/acceptance/route';
import { GET as forecast } from '@/app/api/v1/forecast/route';
import { POST as webhook } from '@/app/api/v1/github/webhook/route';
import { PATCH as patchRule } from '@/app/api/v1/guardrails/[id]/route';
import { GET as exportRule } from '@/app/api/v1/guardrails/export/route';
import { POST as previewRule } from '@/app/api/v1/guardrails/preview/route';
import { POST as createRule, GET as listRules } from '@/app/api/v1/guardrails/route';
import { POST as importCsv } from '@/app/api/v1/imports/route';
import { GET as sampleCsv } from '@/app/api/v1/imports/sample/route';
import { POST as ingest } from '@/app/api/v1/ingest/events/route';
import { GET as overview } from '@/app/api/v1/overview/route';
import { POST as analyzePr } from '@/app/api/v1/pr/analyze/route';
import { GET as service } from '@/app/api/v1/services/[slug]/route';
import { PATCH as settings } from '@/app/api/v1/services/[slug]/settings/route';
import { POST as simulations } from '@/app/api/v1/simulations/route';
import { GET as margins } from '@/app/api/v1/users/margins/route';
import { clientIp, rateLimit, readBody, resetRateLimits, safeEqual } from '@/lib/http';

const URL0 = 'http://localhost/api/v1';
const KEY = { 'x-api-key': 'mp_local_dev', 'content-type': 'application/json' };
const json = (path: string, body: unknown, headers: Record<string, string> = {}, method = 'POST') =>
  new Request(`${URL0}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
const params = <T>(v: T) => ({ params: Promise.resolve(v) });

describe('읽기 API', () => {
  it('overview·forecast는 골든 숫자와 추세 필드를 준다', async () => {
    const o = await (await overview()).json();
    expect(o.kpi.costKrw).toBe(4_837_508);
    const f = await (await forecast()).json();
    expect(f.company).toMatchObject({ p50: 14_996_276, p10: 14_658_682, p90: 15_333_869, trend: null });
    expect(f.services).toHaveLength(3);
  });

  it('없는 서비스는 404', async () => {
    const r = await service(new Request(`${URL0}/services/nope`), params({ slug: 'nope' }));
    expect(r.status).toBe(404);
  });

  it('users/margins: limit·offset이 이상해도 안전한 범위로 자른다', async () => {
    const get = async (q: string) => (await margins(new Request(`${URL0}/users/margins?${q}`))).json();
    const all = await get('service=resume');
    expect(all.total).toBe(176);
    expect(
      (await get('service=resume&offset=-5&limit=3')).rows.map((r: { userRef: string }) => r.userRef),
    ).toEqual(all.rows.slice(0, 3).map((r: { userRef: string }) => r.userRef));
    expect((await get('service=resume&limit=-1')).rows).toHaveLength(1);
    expect((await get('service=resume&limit=abc')).rows).toHaveLength(100);
    expect((await get('service=resume&limit=99999')).rows).toHaveLength(176);
  });

  it('샘플 CSV 3종 다운로드, 모르는 형식은 기본형', async () => {
    for (const f of ['generic', 'openai', 'anthropic', 'zzz']) {
      const r = await sampleCsv(new Request(`${URL0}/imports/sample?format=${f}`));
      expect(r.headers.get('content-type')).toContain('text/csv');
      expect((await r.text()).split('\n').length).toBeGreaterThan(10);
    }
  });
});

describe('ingest·acceptance 인증과 입력 검증', () => {
  it('키가 없거나 틀리면 401', async () => {
    expect((await ingest(json('/ingest/events', { events: [] }))).status).toBe(401);
    expect((await ingest(json('/ingest/events', { events: [] }, { 'x-api-key': 'wrong' }))).status).toBe(401);
    expect((await acceptance(json('/acceptance', [], { authorization: 'Bearer nope' }))).status).toBe(401);
  });

  it('깨진 JSON·events 없음은 400, 빈 배열은 200', async () => {
    expect((await ingest(json('/ingest/events', '{not json', KEY))).status).toBe(400);
    expect((await ingest(json('/ingest/events', { foo: 1 }, KEY))).status).toBe(400);
    expect((await ingest(json('/ingest/events', { events: [] }, KEY))).status).toBe(200);
  });

  it('Bearer 키도 받는다 · 필수 필드가 빠진 이벤트는 거부 이유를 준다', async () => {
    const r = await ingest(
      json('/ingest/events', [{ service: 'chatbot' }], { authorization: 'Bearer mp_local_dev' }),
    );
    expect(r.status).toBe(400);
    const b = await r.json();
    expect(b.accepted).toBe(0);
    expect(b.rejected[0].errors.length).toBeGreaterThan(0);
  });

  it('501건 배치는 통째로 거부', async () => {
    const ev = {
      trace_id: 'x',
      service: 'chatbot',
      provider: 'openai',
      model: 'gpt-4o',
      input_tokens: 1,
      output_tokens: 1,
    };
    const b = await (await ingest(json('/ingest/events', Array(501).fill(ev), KEY))).json();
    expect(b.accepted).toBe(0);
    expect(b.rejected[0].errors[0]).toContain('500');
  });
});

describe('가드레일 규칙', () => {
  it('목록 → 잘못된 값으로 수정하면 400, 숫자가 아닌 id는 400', async () => {
    const { rules } = await (await listRules()).json();
    const r = rules.find((x: { scope_id: string }) => x.scope_id === 'svc_resume');
    const { id, scopeName: _a, updatedAt: _b, ...draft } = r;
    const bad = await patchRule(
      json(`/guardrails/${id}`, { ...draft, alert_pct: 120 }, {}, 'PATCH'),
      params({ id: String(id) }),
    );
    expect(bad.status).toBe(400);
    const nan = await patchRule(json('/guardrails/abc', draft, {}, 'PATCH'), params({ id: 'abc' }));
    expect(nan.status).toBe(400);
    const missing = await patchRule(json('/guardrails/99999', draft, {}, 'PATCH'), params({ id: '99999' }));
    expect(missing.status).toBe(404);
  });

  it('미리보기·생성: 본문이 비면 400', async () => {
    expect((await previewRule(json('/guardrails/preview', 'null'))).status).toBe(400);
    expect((await createRule(json('/guardrails', '{oops'))).status).toBe(400);
  });

  it('export: LiteLLM YAML · 웹훅 JSON · 없는 서비스 404', async () => {
    const y = await (await exportRule(new Request(`${URL0}/guardrails/export?service=resume`))).text();
    expect(y).toContain('anthropic/claude-haiku-4-5');
    const w = await (
      await exportRule(new Request(`${URL0}/guardrails/export?format=webhook&service=resume`))
    ).json();
    expect(w).toHaveLength(18);
    expect((await exportRule(new Request(`${URL0}/guardrails/export?service=nope`))).status).toBe(404);
  });
});

describe('PR 분석·시뮬레이션·설정', () => {
  it('pr/analyze: diff 없음 400 · 프로파일 없는 서비스 404', async () => {
    expect((await analyzePr(json('/pr/analyze', { service: 'chatbot' }))).status).toBe(400);
    const r = await analyzePr(json('/pr/analyze', { service: 'ghost', diff: 'diff --git a/x b/x\n' }));
    expect(r.status).toBe(404);
  });

  it('simulations: 범위를 벗어난 값 400 · 모르는 모델 400 · 없는 서비스 404', async () => {
    expect((await simulations(json('/simulations', { service: 'resume', switch_pct: 150 }))).status).toBe(
      400,
    );
    expect(
      (await simulations(json('/simulations', { service: 'resume', target_model: 'gpt-9' }))).status,
    ).toBe(400);
    expect((await simulations(json('/simulations', { service: 'nope' }))).status).toBe(404);
    const ok = await (await simulations(json('/simulations', { service: 'resume', switch_pct: 70 }))).json();
    expect(ok.to).toBe('claude-haiku-4-5');
  });

  it('settings: 음수 400 · 없는 서비스 400', async () => {
    const bad = await settings(
      json('/services/translate/settings', { std_minutes: -1, hourly_krw: 1 }, {}, 'PATCH'),
      params({ slug: 'translate' }),
    );
    expect(bad.status).toBe(400);
    const none = await settings(
      json('/services/nope/settings', { std_minutes: 10, hourly_krw: 1 }, {}, 'PATCH'),
      params({ slug: 'nope' }),
    );
    expect(none.status).toBe(400);
  });
});

describe('CSV 업로드', () => {
  const form = (fields: Record<string, string | File>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(fields)) f.append(k, v);
    return new Request(`${URL0}/imports`, { method: 'POST', body: f });
  };
  it('파일 없음 400 · mapping JSON 오류 400', async () => {
    expect((await importCsv(form({ note: 'x' }))).status).toBe(400);
    const file = new File(['a,b\n1,2\n'], 'x.csv', { type: 'text/csv' });
    expect((await importCsv(form({ file, mapping: '{bad' }))).status).toBe(400);
  });
  it('CP949(EUC-KR) 파일도 읽는다', async () => {
    // "날짜" EUC-KR 바이트 + 나머지는 ASCII
    const bytes = new Uint8Array([0xb3, 0xaf, 0xc2, 0xa5, 0x2c, 0x61, 0x0a, 0x31, 0x2c, 0x32, 0x0a]);
    const r = await (await importCsv(form({ file: new File([bytes], 'kr.csv') }))).json();
    expect(r.encoding).toBe('cp949');
  });
});

describe('GitHub 웹훅', () => {
  const secret = 'whsec_test';
  const sign = (body: string) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
  const hook = (body: string, headers: Record<string, string>) =>
    new Request(`${URL0}/github/webhook`, { method: 'POST', body, headers });

  it('환경 변수가 없으면 501', async () => {
    expect((await webhook(hook('{}', {}))).status).toBe(501);
  });

  it('서명 틀림 401 · ping 200 · 다른 이벤트는 건너뜀 · 깨진 JSON은 400(500 아님)', async () => {
    process.env.GITHUB_APP_ID = '1';
    process.env.GITHUB_PRIVATE_KEY = 'x';
    process.env.GITHUB_WEBHOOK_SECRET = secret;
    try {
      expect(
        (await webhook(hook('{}', { 'x-hub-signature-256': 'sha256=00', 'x-github-event': 'ping' }))).status,
      ).toBe(401);
      expect(
        (await webhook(hook('{}', { 'x-hub-signature-256': sign('{}'), 'x-github-event': 'ping' }))).status,
      ).toBe(200);
      const sk = await (
        await webhook(hook('{}', { 'x-hub-signature-256': sign('{}'), 'x-github-event': 'issues' }))
      ).json();
      expect(sk.skipped).toBe('issues');
      const broken = '{"action":';
      expect(
        (
          await webhook(
            hook(broken, { 'x-hub-signature-256': sign(broken), 'x-github-event': 'pull_request' }),
          )
        ).status,
      ).toBe(400);
      const noInst = JSON.stringify({ action: 'opened' });
      expect(
        (
          await webhook(
            hook(noInst, { 'x-hub-signature-256': sign(noInst), 'x-github-event': 'pull_request' }),
          )
        ).status,
      ).toBe(400);
    } finally {
      delete process.env.GITHUB_APP_ID;
      delete process.env.GITHUB_PRIVATE_KEY;
      delete process.env.GITHUB_WEBHOOK_SECRET;
    }
  });
  it('워크스페이스가 없으면 데모 DB에 쓰지 않고 503 (쿠키 없는 웹훅 고정)', async () => {
    process.env.GITHUB_APP_ID = '1';
    process.env.GITHUB_PRIVATE_KEY = 'x';
    process.env.GITHUB_WEBHOOK_SECRET = secret;
    try {
      const demo = await getDb();
      const before = await demo.get<{ n: number }>('SELECT COUNT(*) AS n FROM pr_checks');
      const body = JSON.stringify({ action: 'opened', installation: { id: 42 } });
      const r = await webhook(
        hook(body, { 'x-hub-signature-256': sign(body), 'x-github-event': 'pull_request' }),
      );
      expect(r.status).toBe(503);
      const after = await demo.get<{ n: number }>('SELECT COUNT(*) AS n FROM pr_checks');
      expect(after?.n).toBe(before?.n);
    } finally {
      delete process.env.GITHUB_APP_ID;
      delete process.env.GITHUB_PRIVATE_KEY;
      delete process.env.GITHUB_WEBHOOK_SECRET;
    }
  });
});

describe('보호: 본문 크기·호출 횟수·키 비교', () => {
  it('Content-Length가 상한보다 크면 읽기 전에 413', async () => {
    const r = await ingest(
      new Request(`${URL0}/ingest/events`, {
        method: 'POST',
        headers: { ...KEY, 'content-length': '5000000' },
        body: '[]',
      }),
    );
    expect(r.status).toBe(413);
  });

  it('Content-Length 없이 흘려보내도 상한을 넘는 순간 끊는다', async () => {
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(c) {
        sent += 100_000;
        if (sent > 3_000_000) c.close();
        else c.enqueue(new Uint8Array(100_000).fill(32));
      },
    });
    const req = new Request(`${URL0}/x`, { method: 'POST', body: stream, duplex: 'half' } as RequestInit);
    const r = await readBody(req, 1_000_000);
    expect(r.ok).toBe(false);
    expect(sent).toBeLessThan(1_500_000); // 끝까지 읽지 않았다
  });

  it('웹훅·PR 분석도 상한 초과는 413', async () => {
    process.env.GITHUB_APP_ID = '1';
    process.env.GITHUB_PRIVATE_KEY = 'x';
    process.env.GITHUB_WEBHOOK_SECRET = 's';
    try {
      const big = new Request(`${URL0}/github/webhook`, {
        method: 'POST',
        headers: { 'content-length': '9000000' },
        body: '{}',
      });
      expect((await webhook(big)).status).toBe(413);
    } finally {
      delete process.env.GITHUB_APP_ID;
      delete process.env.GITHUB_PRIVATE_KEY;
      delete process.env.GITHUB_WEBHOOK_SECRET;
    }
    const pr = new Request(`${URL0}/pr/analyze`, {
      method: 'POST',
      headers: { 'content-length': '7000000', 'content-type': 'application/json' },
      body: '{}',
    });
    expect((await analyzePr(pr)).status).toBe(413);
  });

  it('호출 횟수: 1분에 N번까지, 넘으면 429 + Retry-After, 1분 뒤 풀림 · 키/IP별로 따로', async () => {
    resetRateLimits();
    const t = 1_000_000;
    for (let i = 0; i < 3; i++) expect(await rateLimit('t', 'a', 3, t + i)).toBeNull();
    const blocked = await rateLimit('t', 'a', 3, t + 10_000);
    expect(blocked?.res.status).toBe(429);
    expect(blocked?.res.headers.get('retry-after')).toBe('50');
    expect(await rateLimit('t', 'b', 3, t + 10_000)).toBeNull(); // 다른 IP는 영향 없음
    expect(await rateLimit('t', 'a', 3, t + 60_001)).toBeNull(); // 다음 창
  });

  it('clientIp: 신뢰 프록시가 아니면 x-forwarded-for를 무시한다(위조 우회 방지)', () => {
    const req = new Request(`${URL0}/x`, { headers: { 'x-forwarded-for': '203.0.113.7' } });
    delete process.env.MARGINPROOF_TRUST_PROXY;
    expect(clientIp(req)).toBe('local');
    process.env.MARGINPROOF_TRUST_PROXY = '1';
    try {
      expect(clientIp(req)).toBe('203.0.113.7');
    } finally {
      delete process.env.MARGINPROOF_TRUST_PROXY;
    }
  });

  it('ingest 틀린 키 홍수는 키 조회 전 IP 선행 제한(601번째 429)', async () => {
    resetRateLimits();
    let last = 0;
    for (let i = 0; i < 601; i++)
      last = (await ingest(json('/ingest/events', { events: [] }, { 'x-api-key': 'wrong' }))).status;
    expect(last).toBe(429);
    resetRateLimits();
  });

  it('ingest 301번째 요청은 429', async () => {
    resetRateLimits();
    process.env.MARGINPROOF_TRUST_PROXY = '1'; // IP별 버킷 분리 확인용
    const h = { ...KEY, 'x-forwarded-for': '203.0.113.7, 10.0.0.1' };
    let last = 0;
    for (let i = 0; i < 301; i++) last = (await ingest(json('/ingest/events', { events: [] }, h))).status;
    expect(last).toBe(429);
    // 다른 IP는 계속 받는다
    expect(
      (await ingest(json('/ingest/events', { events: [] }, { ...KEY, 'x-forwarded-for': '198.51.100.1' })))
        .status,
    ).toBe(200);
    delete process.env.MARGINPROOF_TRUST_PROXY;
    resetRateLimits();
  });

  it('키 비교: 길이가 달라도 false, 같으면 true', () => {
    expect(safeEqual('mp_local_dev', 'mp_local_dev')).toBe(true);
    expect(safeEqual('mp_local_de', 'mp_local_dev')).toBe(false);
    expect(safeEqual(null, 'x')).toBe(false);
  });
});

describe('가드레일 프록시 연동(check/report)', () => {
  it('check: 적자 유저는 강등, block 모드는 429, 모르는 유저는 fail-open', async () => {
    const { POST: check } = await import('@/app/api/v1/guardrails/check/route');
    const deficit = (await (await margins(new Request(`${URL0}/users/margins?state=deficit&limit=1`))).json())
      .rows[0];
    const down = await (
      await check(json('/guardrails/check', { user_ref: deficit.shortId, service: deficit.service }))
    ).json();
    expect(down.decision).toBe('downgrade');
    expect(down.model).toBeTruthy();
    const blocked = await check(
      json('/guardrails/check', { user_ref: deficit.userRef, service: deficit.service, mode: 'block' }),
    );
    expect(blocked.status).toBe(429);
    expect((await blocked.json()).decision).toBe('block');
    const unknown = await (await check(json('/guardrails/check', { user_ref: 'nope' }))).json();
    expect(unknown.decision).toBe('allow');
    expect((await check(json('/guardrails/check', {}))).status).toBe(400);
  });

  it('report: 키 없으면(오버레이 꺼짐) 401, 틀린 키도 401, 개발 키는 sandbox에 저장한다', async () => {
    const { POST: report } = await import('@/app/api/v1/guardrails/report/route');
    const body = {
      user_ref: 'a'.repeat(64),
      service: 'resume',
      model: 'gpt-4o',
      input_tokens: 100,
      output_tokens: 50,
    };
    const savedOverlay = process.env.MARGINPROOF_DEMO_OVERLAY;
    process.env.MARGINPROOF_DEMO_OVERLAY = '0';
    try {
      expect((await report(json('/guardrails/report', body))).status).toBe(401);
      expect((await report(json('/guardrails/report', body, { 'x-api-key': 'mp_live_nope' }))).status).toBe(
        401,
      );
      expect((await report(json('/guardrails/report', body, { 'x-api-key': 'wrong' }))).status).toBe(401);
    } finally {
      if (savedOverlay === undefined) delete process.env.MARGINPROOF_DEMO_OVERLAY;
      else process.env.MARGINPROOF_DEMO_OVERLAY = savedOverlay;
    }
    const r = await (await report(json('/guardrails/report', body, KEY))).json();
    expect(r.persisted).toBe(true);
    expect(r.tenant).toBe('sandbox');
  });
});
