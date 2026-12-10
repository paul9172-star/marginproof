import { describe, expect, it } from 'vitest';
import { sanitizeBatch, sanitizeEvent } from '../src';

const base = {
  trace_id: 't1',
  service: 'chatbot',
  provider: 'openai',
  model: 'gpt-4o',
  input_tokens: 10,
  output_tokens: 5,
  started_at: '2026-12-10T09:00:00+09:00',
  status: 'ok',
};

describe('Zero-Payload 카나리(§3.1.3)', () => {
  it('프롬프트 원문이 들어와도 버리고, 요청은 받아들인다', () => {
    const r = sanitizeEvent({
      ...base,
      prompt: '주민등록번호 900101-1234567 입니다',
      messages: [{ role: 'user', content: '010-1234-5678' }],
    });
    expect(r.ok).toBe(true);
    expect(r.dropped).toEqual(['prompt', 'messages']);
    const stored = JSON.stringify(r.event);
    expect(stored).not.toMatch(/900101|1234-5678/);
    expect(r.event).not.toHaveProperty('prompt');
    expect(r.event).not.toHaveProperty('messages');
  });

  it('화이트리스트 밖 키는 저장하지 않는다(ignored)', () => {
    const r = sanitizeEvent({ ...base, my_debug_blob: 'secret' });
    expect(r.ok).toBe(true);
    expect(r.ignored).toEqual(['my_debug_blob']);
    expect(JSON.stringify(r.event)).not.toContain('secret');
  });

  it('user_ref가 HMAC 64 hex가 아니면(예: 이메일) 거부', () => {
    const r = sanitizeEvent({ ...base, user_ref: 'kim@example.com' });
    expect(r.ok).toBe(false);
    expect(r.errors?.[0]).toMatch(/user_ref/);
  });

  it('식별자 길이 상한(model 64자)', () => {
    expect(sanitizeEvent({ ...base, model: 'x'.repeat(65) }).ok).toBe(false);
  });

  it('배치: 금지 필드 카운터와 거부 행 인덱스', () => {
    const r = sanitizeBatch([
      { ...base, prompt: 'a' },
      { ...base, prompt: 'b', response: 'c' },
      { service: 'x' },
    ]);
    expect(r.accepted).toHaveLength(2);
    expect(r.droppedCounts).toEqual({ prompt: 2, response: 1 });
    expect(r.rejected.map((x) => x.index)).toEqual([2]);
  });

  it('배치 상한 500건', () => {
    const r = sanitizeBatch(Array.from({ length: 501 }, () => base));
    expect(r.accepted).toHaveLength(0);
    expect(r.rejected[0]?.index).toBe(-1);
  });
});
