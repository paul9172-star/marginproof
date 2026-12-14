import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sanitizeEvent } from '@marginproof/core';
import { describe, expect, it, vi } from 'vitest';
import { hmacSha256Hex, Marginproof, normalizeUsage } from '../src';

const tick = () => new Promise((r) => setTimeout(r, 5));

function fakeFetch(statuses: number[] = [200]) {
  const calls: { url: string; body: { events: Record<string, unknown>[] } }[] = [];
  let i = 0;
  const f = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    const status = statuses[Math.min(i++, statuses.length - 1)]!;
    return new Response(JSON.stringify({ accepted: 1, dropped: [] }), { status });
  });
  return { f: f as unknown as typeof fetch, calls };
}

const openaiChat = {
  id: 'chatcmpl-1',
  model: 'gpt-4o-2024-08-06',
  choices: [{ message: { role: 'assistant', content: '고객님의 주민번호 900101-1234567 확인했습니다' } }],
  usage: { prompt_tokens: 5000, completion_tokens: 1500, prompt_tokens_details: { cached_tokens: 1000 } },
};

describe('usage 정규화 — input_tokens는 "비캐시 입력"', () => {
  it('OpenAI Chat: prompt_tokens − cached', () => {
    expect(normalizeUsage(openaiChat)).toEqual({
      provider: 'openai',
      model: 'gpt-4o-2024-08-06',
      inputTokens: 4000,
      outputTokens: 1500,
      cachedInputTokens: 1000,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
    });
  });

  it('OpenAI Responses API', () => {
    const u = normalizeUsage({
      model: 'gpt-4.1',
      usage: {
        input_tokens: 800,
        output_tokens: 200,
        input_tokens_details: { cached_tokens: 300 },
        output_tokens_details: { reasoning_tokens: 50 },
      },
    });
    expect(u).toMatchObject({
      provider: 'openai',
      inputTokens: 500,
      cachedInputTokens: 300,
      outputTokens: 200,
      reasoningTokens: 50,
    });
  });

  it('Anthropic: input_tokens는 이미 비캐시, cache_read/creation 분리', () => {
    const u = normalizeUsage({
      model: 'claude-sonnet-4-5',
      content: [{ type: 'text', text: '비밀 본문' }],
      usage: {
        input_tokens: 4500,
        output_tokens: 900,
        cache_read_input_tokens: 10000,
        cache_creation_input_tokens: 2000,
      },
    });
    expect(u).toEqual({
      provider: 'anthropic',
      model: 'claude-sonnet-4-5',
      inputTokens: 4500,
      outputTokens: 900,
      cachedInputTokens: 10000,
      cacheWriteTokens: 2000,
      reasoningTokens: 0,
    });
  });

  it('Gemini usageMetadata', () => {
    const u = normalizeUsage({
      modelVersion: 'gemini-2.5-flash',
      usageMetadata: {
        promptTokenCount: 1000,
        candidatesTokenCount: 300,
        cachedContentTokenCount: 200,
        thoughtsTokenCount: 100,
      },
    });
    expect(u).toMatchObject({
      provider: 'google',
      inputTokens: 800,
      outputTokens: 400,
      cachedInputTokens: 200,
    });
  });

  it('알 수 없는 형태는 null', () => {
    expect(normalizeUsage({ foo: 1 })).toBeNull();
    expect(normalizeUsage(null)).toBeNull();
  });
});

describe('track()', () => {
  it('결과를 그대로 돌려주고, 본문은 이벤트에 절대 들어가지 않는다', async () => {
    const { f, calls } = fakeFetch();
    const mp = new Marginproof({
      key: 'k',
      service: 'chatbot',
      fetch: f,
      flushIntervalMs: 0,
      userSalt: 'salt',
    });
    const res = await mp.track(
      { traceId: 't1', featureId: 'refund_qa', userId: 'kim@example.com', planTier: 'pro' },
      async () => openaiChat,
    );
    expect(res).toBe(openaiChat);
    await tick();
    await mp.flush();
    expect(calls).toHaveLength(1);
    const ev = calls[0]!.body.events[0]!;
    const json = JSON.stringify(calls[0]!.body);
    expect(json).not.toMatch(/900101|주민번호|kim@example\.com/);
    expect(ev).toMatchObject({
      trace_id: 't1',
      service: 'chatbot',
      model: 'gpt-4o-2024-08-06',
      input_tokens: 4000,
      cached_input_tokens: 1000,
      status: 'ok',
      plan_tier: 'pro',
    });
    expect(ev.user_ref).toBe(await hmacSha256Hex('salt', 'kim@example.com'));
    expect(calls[0]!.url).toBe('http://localhost:3000/api/v1/ingest/events');
  });

  it('SDK가 만든 이벤트는 서버 Zero-Payload 스키마를 그대로 통과한다', async () => {
    const { f, calls } = fakeFetch();
    const mp = new Marginproof({ key: 'k', service: 'resume', fetch: f, flushIntervalMs: 0 });
    await mp.track({ traceId: 't2', step: 'analyze', provider: 'anthropic' }, async () => ({
      model: 'claude-sonnet-4-5',
      usage: {
        input_tokens: 4500,
        output_tokens: 900,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      },
    }));
    await tick();
    await mp.flush();
    const r = sanitizeEvent(calls[0]!.body.events[0]);
    expect(r.ok).toBe(true);
    expect(r.dropped).toEqual([]);
    expect(r.ignored).toEqual([]);
  });

  it('{ result, usage } 형태도 받는다(3줄 예제 형태)', async () => {
    const { f, calls } = fakeFetch();
    const mp = new Marginproof({ key: 'k', service: 'chatbot', fetch: f, flushIntervalMs: 0 });
    const out = await mp.track({ traceId: 't3' }, async () => ({
      result: openaiChat,
      usage: openaiChat.usage,
    }));
    expect(out).toBe(openaiChat);
    await tick();
    await mp.flush();
    expect(calls[0]!.body.events[0]).toMatchObject({ model: 'gpt-4o-2024-08-06', output_tokens: 1500 });
  });

  it('사용자 함수 에러는 다시 던지고, 실패 이벤트(status=error, 429→rate_limit)를 남긴다', async () => {
    const { f, calls } = fakeFetch();
    const mp = new Marginproof({ key: 'k', service: 'chatbot', fetch: f, flushIntervalMs: 0 });
    const err = Object.assign(new Error('Too Many Requests'), { status: 429 });
    await expect(mp.track({ traceId: 't4', model: 'gpt-4o' }, async () => Promise.reject(err))).rejects.toBe(
      err,
    );
    await tick();
    await mp.flush();
    expect(calls[0]!.body.events[0]).toMatchObject({
      status: 'error',
      error_code: 'rate_limit',
      input_tokens: 0,
    });
  });

  it('userSalt가 없으면 원문 userId를 보내지 않는다', async () => {
    const { f, calls } = fakeFetch();
    const warn = vi.fn();
    const mp = new Marginproof({ key: 'k', service: 'chatbot', fetch: f, flushIntervalMs: 0, warn });
    await mp.track({ traceId: 't5', userId: 'user-123' }, async () => openaiChat);
    await tick();
    await mp.flush();
    expect(calls[0]!.body.events[0]).not.toHaveProperty('user_ref');
    expect(JSON.stringify(calls[0]!.body)).not.toContain('user-123');
    expect(warn).toHaveBeenCalled();
  });

  it('재시도 표시: attempt>1이면 is_retry=true', async () => {
    const { f, calls } = fakeFetch();
    const mp = new Marginproof({ key: 'k', service: 'chatbot', fetch: f, flushIntervalMs: 0 });
    await mp.track({ traceId: 't6', attempt: 2 }, async () => openaiChat);
    await tick();
    await mp.flush();
    expect(calls[0]!.body.events[0]).toMatchObject({ attempt: 2, is_retry: true });
  });
});

describe('배치·재시도·fail-open', () => {
  it('maxBatch에 도달하면 자동 전송', async () => {
    const { f, calls } = fakeFetch();
    const mp = new Marginproof({ key: 'k', service: 'chatbot', fetch: f, flushIntervalMs: 0, maxBatch: 3 });
    for (let i = 0; i < 3; i++) await mp.track({ traceId: `b${i}` }, async () => openaiChat);
    await tick();
    await mp.flush();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body.events).toHaveLength(3);
  });

  it('5xx는 지수 백오프로 재시도 후 성공', async () => {
    const { f, calls } = fakeFetch([503, 503, 200]);
    const mp = new Marginproof({
      key: 'k',
      service: 'chatbot',
      fetch: f,
      flushIntervalMs: 0,
      retryBaseMs: 1,
    });
    await mp.track({ traceId: 'r1' }, async () => openaiChat);
    await mp.track({ traceId: 'r1', step: 'second' }, async () => openaiChat);
    await tick();
    await mp.flush();
    expect(calls).toHaveLength(3);
    const ids = calls.map((c) => c.body.events.map((e) => e.event_id));
    expect(ids[0]).toHaveLength(2);
    expect(ids[0]![0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(ids[0]![0]).not.toBe(ids[0]![1]);
    expect(ids[1]).toEqual(ids[0]);
    expect(ids[2]).toEqual(ids[0]);
    expect(mp.pending()).toHaveLength(0);
  });

  it('네트워크가 계속 실패해도 throw하지 않고 큐에 남긴 뒤 파일에 보관 → 다음 실행에서 복구', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mp-sdk-'));
    const queueFile = join(dir, 'queue.jsonl');
    const onError = vi.fn();
    const down = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;
    const mp = new Marginproof({
      key: 'k',
      service: 'chatbot',
      fetch: down,
      flushIntervalMs: 0,
      retryBaseMs: 1,
      maxRetries: 1,
      queueFile,
      onError,
    });
    await mp.track({ traceId: 'q1' }, async () => openaiChat);
    await tick();
    await expect(mp.flush()).resolves.toBeUndefined();
    expect(onError).toHaveBeenCalled();
    expect(mp.pending()).toHaveLength(1);
    const eventId = mp.pending()[0]!.event_id;
    expect(eventId).toMatch(/^[0-9a-f-]{36}$/);
    expect(readFileSync(queueFile, 'utf8')).toContain('"trace_id":"q1"');
    expect(readFileSync(queueFile, 'utf8')).toContain(`"event_id":"${eventId}"`);

    const { f, calls } = fakeFetch();
    const mp2 = new Marginproof({ key: 'k', service: 'chatbot', fetch: f, flushIntervalMs: 0, queueFile });
    await mp2.flush();
    expect(calls[0]!.body.events[0]).toMatchObject({ trace_id: 'q1', event_id: eventId });
    expect(readFileSync(queueFile, 'utf8')).toBe('');
  });

  it('4xx(429 제외)는 재시도하지 않고 버린다', async () => {
    const { f, calls } = fakeFetch([401]);
    const onError = vi.fn();
    const mp = new Marginproof({
      key: 'bad',
      service: 'chatbot',
      fetch: f,
      flushIntervalMs: 0,
      onError,
      retryBaseMs: 1,
    });
    await mp.track({ traceId: 'x' }, async () => openaiChat);
    await tick();
    await mp.flush();
    expect(calls).toHaveLength(1);
    expect(onError).toHaveBeenCalled();
    expect(mp.pending()).toHaveLength(0);
  });

  it('record(): 스트리밍 중단을 수동 기록', async () => {
    const { f, calls } = fakeFetch();
    const mp = new Marginproof({ key: 'k', service: 'chatbot', fetch: f, flushIntervalMs: 0 });
    mp.record({
      traceId: 's1',
      model: 'gpt-4o',
      provider: 'openai',
      stream: true,
      streamAborted: true,
      usage: { inputTokens: 5000, outputTokens: 600 },
    });
    await tick();
    await mp.flush();
    expect(calls[0]!.body.events[0]).toMatchObject({
      status: 'aborted',
      stream: true,
      stream_aborted: true,
      output_tokens: 600,
    });
  });
});

describe('서버 보호 응답 처리(413·429)', () => {
  it('413이면 배치를 반으로 나눠 다시 보낸다 — 이벤트를 버리지 않는다', async () => {
    const sizes: number[] = [];
    const f = vi.fn(async (_u: unknown, init?: RequestInit) => {
      const n = JSON.parse(String(init?.body)).events.length;
      sizes.push(n);
      return new Response('{}', { status: n > 2 ? 413 : 200 });
    }) as unknown as typeof fetch;
    const mp = new Marginproof({ key: 'k', service: 'chatbot', fetch: f, flushIntervalMs: 0, maxBatch: 100 });
    for (let i = 0; i < 5; i++) await mp.track({ traceId: `s${i}` }, async () => openaiChat);
    await tick();
    await mp.flush();
    expect(sizes).toEqual([5, 3, 2, 1, 2]);
    expect(mp.pending()).toHaveLength(0);
  });

  it('쪼개 보내다 뒤쪽이 계속 실패하면 보낸 앞쪽만 큐에서 빠진다(중복 전송 없음)', async () => {
    const sent: string[] = [];
    const f = vi.fn(async (_u: unknown, init?: RequestInit) => {
      const evs = JSON.parse(String(init?.body)).events as { trace_id: string }[];
      if (evs.length > 2) return new Response('{}', { status: 413 });
      if (evs.some((e) => e.trace_id === 'p3')) throw new Error('ECONNRESET');
      sent.push(...evs.map((e) => e.trace_id));
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;
    const mp = new Marginproof({
      key: 'k',
      service: 'chatbot',
      fetch: f,
      flushIntervalMs: 0,
      retryBaseMs: 1,
      maxRetries: 1,
    });
    for (let i = 0; i < 4; i++) await mp.track({ traceId: `p${i}` }, async () => openaiChat);
    await tick();
    await mp.flush();
    expect(sent).toEqual(['p0', 'p1']);
    expect(mp.pending().map((e) => e.trace_id)).toEqual(['p2', 'p3']);
  });

  it('429의 Retry-After만큼 기다린 뒤 재시도', async () => {
    const at: number[] = [];
    const f = vi.fn(async () => {
      at.push(Date.now());
      return at.length === 1
        ? new Response('{}', { status: 429, headers: { 'retry-after': '1' } })
        : new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;
    const mp = new Marginproof({
      key: 'k',
      service: 'chatbot',
      fetch: f,
      flushIntervalMs: 0,
      retryBaseMs: 1,
    });
    await mp.track({ traceId: 'ra' }, async () => openaiChat);
    await tick();
    await mp.flush();
    expect(at).toHaveLength(2);
    expect(at[1]! - at[0]!).toBeGreaterThanOrEqual(950);
    expect(mp.pending()).toHaveLength(0);
  });
});

describe('바로 종료해도 빠지지 않는다(서버리스·짧은 스크립트)', () => {
  const capture = () => {
    const sent: { user_ref?: string; trace_id: string }[] = [];
    const f = vi.fn(async (_u: unknown, init?: RequestInit) => {
      sent.push(...JSON.parse(String(init?.body)).events);
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;
    return { sent, f };
  };

  it('userSalt로 해시하는 track() 직후 shutdown() — 이벤트가 전송된다', async () => {
    const { sent, f } = capture();
    const mp = new Marginproof({ key: 'k', service: 'chatbot', fetch: f, flushIntervalMs: 0, userSalt: 's' });
    await mp.track({ traceId: 'q1', userId: 'user-1' }, async () => openaiChat);
    await mp.track({ traceId: 'q1', userId: 'user-1', step: 'b' }, async () => openaiChat);
    await mp.shutdown();
    expect(sent.map((e) => e.trace_id)).toEqual(['q1', 'q1']);
    expect(sent[0]!.user_ref).toMatch(/^[0-9a-f]{64}$/);
  });

  it('record() 직후 shutdown() — 조립이 끝날 때까지 기다렸다 보낸다', async () => {
    const { sent, f } = capture();
    const mp = new Marginproof({ key: 'k', service: 'chatbot', fetch: f, flushIntervalMs: 0, userSalt: 's' });
    mp.record({
      traceId: 'r1',
      userId: 'u',
      model: 'gpt-4o',
      provider: 'openai',
      usage: { inputTokens: 10, outputTokens: 5 },
    });
    await mp.shutdown();
    expect(sent.map((e) => e.trace_id)).toEqual(['r1']);
  });

  it('감싼 함수가 실패해도 실패 이벤트가 전송되고 원래 오류는 그대로 던진다', async () => {
    const { sent, f } = capture();
    const mp = new Marginproof({ key: 'k', service: 'chatbot', fetch: f, flushIntervalMs: 0, userSalt: 's' });
    await expect(
      mp.track({ traceId: 'e1', userId: 'u', model: 'gpt-4o' }, async () =>
        Promise.reject(new Error('boom')),
      ),
    ).rejects.toThrow('boom');
    await mp.shutdown();
    expect(sent).toHaveLength(1);
  });
});
