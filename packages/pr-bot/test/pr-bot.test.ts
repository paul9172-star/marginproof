import { createHmac, createVerify, generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  analyzeDiff,
  COMMENT_MARKER,
  countTokens,
  createAppJwt,
  DEFAULT_CONFIG,
  decideGate,
  GitHubClient,
  globToRegExp,
  handlePullRequest,
  type Profile,
  parseConfig,
  parseUnifiedDiff,
  predict,
  traceCostKrw,
  verifyWebhookSignature,
} from '../src';
import { runCli } from '../src/cli';

const fx = (name: string) => readFileSync(join(__dirname, '..', 'fixtures', `${name}.diff`), 'utf8');

// 데모 DB 실측값과 같은 형태의 프로파일(챗봇: 기본형 5,000/1,500 · 자소서: 6콜 평균)
const CHAT: Profile = {
  service: 'chatbot',
  model: 'gpt-4o',
  avgInputTokens: 5000,
  avgOutputTokens: 1500,
  callsPerTrace: 1,
  retryRate: 0,
  cachedShare: 0,
  monthlyTraces: 196_500,
  source: 'measured',
  sampleTraces: 63_420,
};
const RESUME: Profile = {
  service: 'resume',
  model: 'claude-sonnet-4-5',
  avgInputTokens: 8333,
  avgOutputTokens: 2667,
  callsPerTrace: 6,
  retryRate: 0,
  cachedShare: 0.3,
  monthlyTraces: 10_590,
  source: 'measured',
  sampleTraces: 3_416,
};

describe('diff 파서', () => {
  it('파일·hunk·줄 번호', () => {
    const files = parseUnifiedDiff(fx('prompt-growth'));
    expect(files.map((f) => f.path)).toEqual(['src/prompts/refund.ts', 'src/agent.ts']);
    const agent = files[1]!;
    const plus = agent.hunks[0]!.lines.find((l) => l.type === '+')!;
    expect(plus.text).toContain("'gpt-4.1'");
    expect(plus.newLine).toBe(39);
  });

  it('새 파일·삭제 파일 상태', () => {
    const d = parseUnifiedDiff(
      'diff --git a/x.prompt b/x.prompt\nnew file mode 100644\n--- /dev/null\n+++ b/x.prompt\n@@ -0,0 +1,1 @@\n+hello world\n',
    );
    expect(d[0]).toMatchObject({ path: 'x.prompt', oldPath: null, status: 'added' });
  });

  it('glob', () => {
    expect(globToRegExp('**/prompts/**').test('src/prompts/refund.ts')).toBe(true);
    expect(globToRegExp('**/*.test.*').test('src/agent.test.ts')).toBe(true);
    expect(globToRegExp('docs/**').test('src/docs.ts')).toBe(false);
  });
});

describe('토크나이저', () => {
  it('OpenAI는 o200k, Anthropic은 cl100k × 1.1(보수)', () => {
    const t = 'Hello, world! 안녕하세요 반갑습니다.';
    const o = countTokens(t, 'gpt-4o');
    const c = countTokens(t, 'claude-sonnet-4-5');
    expect(o).toBeGreaterThan(5);
    expect(c).toBeGreaterThanOrEqual(Math.ceil(countTokens(t, 'gpt-3.5-turbo') * 1.1));
  });
});

describe('원가 계산은 core와 같다', () => {
  it('기본형 챗봇 1건 = ₩37.95 (대시보드 §7.2와 동일)', () => {
    expect(
      traceCostKrw(
        {
          model: 'gpt-4o',
          inputTokens: 5000,
          outputTokens: 1500,
          callsPerTrace: 1,
          retryRate: 0,
          cachedShare: 0,
        },
        1380,
      ),
    ).toBeCloseTo(37.95, 10);
  });
});

describe('감지 규칙 + 예측 (픽스처)', () => {
  it('① 프롬프트 증가 + 모델 교체(기획서 §5.4 예시 상황)', () => {
    const r = analyzeDiff({ diff: fx('prompt-growth'), profile: CHAT });
    expect(r.detections.map((d) => d.kind)).toEqual(['prompt_size', 'model_change']);
    const tokens = r.detections[0]!.effect.inputTokensDelta!;
    expect(tokens).toBeGreaterThan(3000);
    expect(r.detections[1]!.effect).toEqual({ modelFrom: 'gpt-4o', modelTo: 'gpt-4.1', sites: 1 });
    // head = gpt-4.1 × (5000+Δ)/1500 → (5000+Δ)×2 + 1500×8 micros
    const expected = (((5000 + tokens) * 2 + 1500 * 8) * 1380) / 1e6;
    expect(r.prediction.head.unitKrw).toBeCloseTo(expected, 8);
    expect(r.prediction.monthlyDeltaKrw).toBe(Math.round((expected - 37.95) * 196_500));
    // +5.5%라 % 경보는 아니지만 월 영향 ₩100,000 초과로 경고
    expect(r.gate.result).toBe('warn');
    expect(r.gate.reasons[0]).toMatch(/월 영향/);
  });

  it('② 반복문 안 LLM 호출 → 호출 수 +3(가정) → 차단 조건이지만 신뢰도 낮아 경고', () => {
    const r = analyzeDiff({
      diff: fx('loop-call'),
      profile: RESUME,
      config: { ...DEFAULT_CONFIG, gate: 'block' },
    });
    expect(r.detections.map((d) => d.kind)).toEqual(['loop_call']);
    expect(r.prediction.head.callsPerTrace).toBe(9);
    expect(r.prediction.deltaPct).toBeCloseTo(50, 6);
    expect(r.gate).toMatchObject({ result: 'warn', wouldBlock: true });
  });

  it('③ Sonnet → Haiku(6콜 중 1곳만 교체): 1/6 × (1 − 1/3) = −11.1%, 통과', () => {
    const r = analyzeDiff({ diff: fx('model-downgrade'), profile: RESUME });
    expect(r.prediction.head.altModel).toBe('claude-haiku-4-5');
    expect(r.prediction.head.altFraction).toBeCloseTo(1 / 6, 10);
    expect(r.prediction.deltaPct).toBeCloseTo(-11.11, 1);
    expect(r.gate.result).toBe('pass');
  });

  it('호출 1개짜리 서비스에서 모델 교체는 전체 교체', () => {
    const one = { ...RESUME, callsPerTrace: 1 };
    const r = analyzeDiff({ diff: fx('model-downgrade'), profile: one });
    expect(r.prediction.head.model).toBe('claude-haiku-4-5');
    expect(r.prediction.deltaPct).toBeCloseTo(-66.67, 1);
  });

  it('④ 캐시 제거 → 캐시 비율 0', () => {
    const r = analyzeDiff({ diff: fx('cache-removed'), profile: RESUME });
    expect(r.detections[0]?.effect.cache).toBe('off');
    expect(r.prediction.head.cachedShare).toBe(0);
    expect(r.prediction.deltaKrw).toBeGreaterThan(0);
  });

  it('⑤ RAG top_k 3 → 10: 입력 +2,800 토큰', () => {
    const r = analyzeDiff({ diff: fx('rag-topk'), profile: CHAT });
    expect(r.detections[0]?.effect.inputTokensDelta).toBe(2800);
    expect(r.prediction.head.inputTokens).toBe(7800);
    expect(r.gate.result).toBe('warn'); // +25.5% ≥ 20%
  });

  it('⑥ CSS·테스트 파일만 바뀐 PR은 감지 0건(테스트 파일의 모델명은 무시)', () => {
    const r = analyzeDiff({ diff: fx('no-ai'), profile: CHAT });
    expect(r.detections).toEqual([]);
    expect(r.gate.result).toBe('pass');
    expect(r.comment).toContain('감지된 변화 없음');
  });

  it('다른 모델 기능의 교체는 서비스 주력 모델 교체로 보지 않는다', () => {
    const r = analyzeDiff({ diff: fx('model-downgrade'), profile: CHAT });
    expect(r.prediction.head.model).toBe('gpt-4o');
    expect(r.prediction.head.altModel).toBeUndefined();
  });
});

describe('게이트(§5.3)', () => {
  const base = predict(CHAT, [], DEFAULT_CONFIG);
  const mk = (unitHead: number, conf = 0.9) => ({
    ...base,
    head: { ...base.head, unitKrw: unitHead },
    deltaKrw: unitHead - base.base.unitKrw,
    deltaPct: ((unitHead - base.base.unitKrw) / base.base.unitKrw) * 100,
    monthlyDeltaKrw: 0,
    confidence: conf,
  });

  it('+20% 경고, +50% 차단(block 모드), warn 모드는 경고로 낮춤', () => {
    expect(decideGate(mk(46), DEFAULT_CONFIG).result).toBe('warn');
    expect(decideGate(mk(60), { ...DEFAULT_CONFIG, gate: 'block' }).result).toBe('block');
    expect(decideGate(mk(60), DEFAULT_CONFIG)).toMatchObject({
      result: 'warn',
      wouldBlock: true,
      conclusion: 'neutral',
    });
  });

  it('신뢰도 70% 미만이면 block 모드여도 경고', () => {
    expect(decideGate(mk(60, 0.6), { ...DEFAULT_CONFIG, gate: 'block' }).result).toBe('warn');
  });

  it('건당 +₩100 이상은 % 와 무관하게 차단 조건', () => {
    const p = { ...mk(40), deltaKrw: 120, deltaPct: 10 };
    expect(decideGate(p, { ...DEFAULT_CONFIG, gate: 'block' }).result).toBe('block');
  });

  it('cost-override 라벨·[cost-ok] 커밋으로 통과', () => {
    expect(
      decideGate(mk(60), { ...DEFAULT_CONFIG, gate: 'block' }, { labels: ['cost-override'] }).result,
    ).toBe('override');
    expect(
      decideGate(
        mk(60),
        { ...DEFAULT_CONFIG, gate: 'block' },
        { commitMessages: ['fix: 정책 추가 [cost-ok]'] },
      ).conclusion,
    ).toBe('success');
  });
});

describe('설정', () => {
  it('.marginproof.yml 파싱 + 기본 제외 유지', () => {
    const c = parseConfig(
      'service: resume\ngate: block\nexclude: ["legacy/**"]\nthresholds: { pct: 30 }\nprofile: { model: gpt-4o, avg_input_tokens: 4000 }',
    );
    expect(c.service).toBe('resume');
    expect(c.gate).toBe('block');
    expect(c.thresholds.pct).toBe(30);
    expect(c.thresholds.blockPct).toBe(50);
    expect(c.exclude).toContain('legacy/**');
    expect(c.exclude).toContain('**/*.test.*');
    expect(c.profile?.avgInputTokens).toBe(4000);
  });
});

describe('GitHub 연동(오프라인)', () => {
  it('웹훅 서명 검증', () => {
    const body = '{"action":"opened"}';
    const sig = `sha256=${createHmac('sha256', 's3cret').update(body).digest('hex')}`;
    expect(verifyWebhookSignature('s3cret', body, sig)).toBe(true);
    expect(verifyWebhookSignature('s3cret', body, 'sha256=00')).toBe(false);
    expect(verifyWebhookSignature('s3cret', body, null)).toBe(false);
  });

  it('App JWT(RS256) — 공개키로 검증된다', () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwt = createAppJwt(
      '12345',
      privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      1_800_000_000,
    );
    const [h, p, s] = jwt.split('.');
    expect(JSON.parse(Buffer.from(p!, 'base64url').toString())).toEqual({
      iat: 1_799_999_940,
      exp: 1_800_000_540,
      iss: '12345',
    });
    expect(
      createVerify('RSA-SHA256').update(`${h}.${p}`).verify(publicKey, Buffer.from(s!, 'base64url')),
    ).toBe(true);
  });

  it('pull_request 이벤트 → 코멘트 생성, 다음 커밋은 같은 코멘트 갱신(sticky) + check run', async () => {
    const comments: { id: number; body: string }[] = [];
    const checks: { conclusion: string; output: { title: string } }[] = [];
    const fake = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      const method = init?.method ?? 'GET';
      const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
      if (u.includes('/contents/.marginproof.yml'))
        return new Response('service: chatbot\ngate: warn\n', { status: 200 });
      if (u.endsWith('/pulls/7')) return new Response(fx('prompt-growth'), { status: 200 });
      if (u.includes('/pulls/7/commits')) return json([{ commit: { message: 'feat: 환불 정책 표' } }]);
      if (u.includes('/issues/7/comments') && method === 'GET') return json(comments);
      if (u.includes('/issues/7/comments') && method === 'POST') {
        const c = { id: 100 + comments.length, body: JSON.parse(String(init?.body)).body };
        comments.push(c);
        return json(c, 201);
      }
      if (u.includes('/issues/comments/') && method === 'PATCH') {
        const id = Number(u.split('/').pop());
        comments.find((c) => c.id === id)!.body = JSON.parse(String(init?.body)).body;
        return json({ id });
      }
      if (u.endsWith('/check-runs')) {
        checks.push(JSON.parse(String(init?.body)));
        return json({ id: 1 }, 201);
      }
      return json({ message: 'not found' }, 404);
    }) as typeof fetch;
    const client = new GitHubClient({ token: 't', fetch: fake });
    const ev = {
      action: 'opened',
      number: 7,
      pull_request: { head: { sha: 'abc', ref: 'feat' }, base: { sha: 'def', ref: 'main' }, labels: [] },
      repository: { name: 'shop', owner: { login: 'haru' } },
    };
    const out1 = await handlePullRequest(ev, { client, loadProfile: async () => CHAT });
    const out2 = await handlePullRequest(
      { ...ev, action: 'synchronize' },
      { client, loadProfile: async () => CHAT },
    );
    expect(out1.skipped).toBe(false);
    expect(comments).toHaveLength(1);
    expect(comments[0]!.body.startsWith(COMMENT_MARKER)).toBe(true);
    expect(out2.skipped === false && out2.commentId).toBe(100);
    expect(checks).toHaveLength(2);
    expect(checks[0]!.conclusion).toBe('neutral');
    expect(checks[0]!.output.title).toMatch(/건당 원가 \+\d+%/);
    expect(
      (await handlePullRequest({ ...ev, action: 'closed' }, { client, loadProfile: async () => CHAT }))
        .skipped,
    ).toBe(true);
  });
});

describe('CLI', () => {
  const io = (argv: string[], cwd: string, extra: Partial<Parameters<typeof runCli>[0]> = {}) => {
    let out = '';
    let err = '';
    return {
      run: () => runCli({ argv, cwd, stdout: (s) => (out += s), stderr: (s) => (err += s), ...extra }),
      get out() {
        return out;
      },
      get err() {
        return err;
      },
    };
  };

  it('init → scan(--json, git 주입) → 차단이면 종료 코드 1', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mp-cli-'));
    expect(await io(['init'], dir).run()).toBe(0);
    // 수동 프로파일로 resume 서비스, block 모드
    writeFileSync(
      join(dir, '.marginproof.yml'),
      'service: resume\ngate: block\nprofile: { model: claude-sonnet-4-5, avg_input_tokens: 8333, avg_output_tokens: 2667, calls_per_trace: 6, monthly_traces: 10590 }\n',
    );
    const git = () => fx('model-downgrade');
    const a = io(['scan', '--json'], dir, { git });
    expect(await a.run()).toBe(0);
    const j = JSON.parse(a.out);
    expect(j.profile_source).toBe('config');
    expect(j.gate.result).toBe('pass');
    expect(j.prediction.deltaPct).toBeCloseTo(-11.11, 1);

    // 프롬프트 +3,500 토큰 → 소네트 6콜에 모두 실린다고 가정 → 큰 폭 증가 → 차단(신뢰도 0.9×0.8=0.72)
    const b = io(['scan', '--diff', join(__dirname, '..', 'fixtures', 'prompt-growth.diff')], dir);
    expect(await b.run()).toBe(1);
    expect(b.out).toContain(COMMENT_MARKER);
    expect(b.out).toContain('⛔ 차단');
  });

  it('API가 있으면 실측 프로파일을 쓰고, 오프라인이면 수동 프로파일로', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mp-cli-'));
    writeFileSync(
      join(dir, '.marginproof.yml'),
      'service: chatbot\napi: http://mp.local\nprofile: { model: gpt-4o }\n',
    );
    const ok = (async () => new Response(JSON.stringify(CHAT), { status: 200 })) as unknown as typeof fetch;
    const a = io(['scan', '--json', '--diff', join(__dirname, '..', 'fixtures', 'rag-topk.diff')], dir, {
      fetch: ok,
    });
    await a.run();
    expect(JSON.parse(a.out).profile_source).toBe('measured');
    const down = (async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    const b = io(['scan', '--json', '--diff', join(__dirname, '..', 'fixtures', 'rag-topk.diff')], dir, {
      fetch: down,
    });
    await b.run();
    expect(JSON.parse(b.out).profile_source).toBe('config');
  });

  it('프로파일이 없으면 종료 코드 2', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mp-cli-'));
    const a = io(['scan', '--diff', join(__dirname, '..', 'fixtures', 'no-ai.diff')], dir);
    expect(await a.run()).toBe(2);
    expect(a.err).toContain('프로파일');
  });
});
