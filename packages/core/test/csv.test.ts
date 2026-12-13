import { describe, expect, it } from 'vitest';
import { analyzeCsv, parseCsv, parseTimestamp, suggestMapping } from '../src';

describe('CSV 파서', () => {
  it('따옴표·이스케이프·CRLF', () => {
    expect(parseCsv('a,b\r\n"x,1","he said ""hi"""\r\n')).toEqual([
      ['a', 'b'],
      ['x,1', 'he said "hi"'],
    ]);
  });

  it('탭 구분자 자동 감지', () => {
    expect(parseCsv('a\tb\n1\t2')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('날짜 형식', () => {
    expect(parseTimestamp('2026-12-10')).toBe('2026-12-10T00:00:00.000Z');
    expect(parseTimestamp('2026.12.10')).toBe('2026-12-10T00:00:00.000Z');
    expect(parseTimestamp('1796860800')).toBe('2026-12-10T00:00:00.000Z');
    expect(parseTimestamp('어제')).toBeNull();
  });
});

describe('컬럼 별칭 매핑', () => {
  it('OpenAI식 prompt_tokens/completion_tokens, 한국어 헤더를 인식', () => {
    const m = suggestMapping(['created_at', 'model_name', 'prompt_tokens', 'completion_tokens', '비용']);
    const by = Object.fromEntries(m.map((x) => [x.column, x.header]));
    expect(by.timestamp).toBe('created_at');
    expect(by.model).toBe('model_name');
    expect(by.input_tokens).toBe('prompt_tokens');
    expect(by.output_tokens).toBe('completion_tokens');
    expect(by.cost_usd).toBe('비용');
  });
});

describe('즉시 분석', () => {
  const csv = [
    'timestamp,model,input_tokens,output_tokens,service,trace_id,status,is_retry',
    '2026-12-01T10:00:00+09:00,gpt-4o,5000,1500,chatbot,t1,ok,false',
    '2026-12-01T10:01:00+09:00,gpt-4o,5000,0,chatbot,t2,error,false',
    '2026-12-01T10:01:05+09:00,gpt-4o,5000,1500,chatbot,t2,ok,true',
    '2026-12-02T11:00:00+09:00,claude-sonnet-4.5,50000,16000,resume,t3,ok,false',
    '2026-12-02T11:00:00+09:00,my-custom-model,100,100,resume,t4,ok,false',
    'not-a-date,gpt-4o,1,1,chatbot,t5,ok,false',
  ].join('\n');

  it('비용·서비스·거부 행·단가 미등록', () => {
    const a = analyzeCsv(csv, { usdKrw: 1380, fileName: 'usage.csv' });
    expect(a.missingRequired).toEqual([]);
    expect(a.rowsTotal).toBe(6);
    expect(a.rowsAccepted).toBe(5);
    expect(a.rejected).toHaveLength(1);
    expect(a.rejected[0]?.line).toBe(7);
    // 27,500 + 12,500 + 27,500 + 390,000 micros
    expect(a.totalMicros).toBe(457_500);
    expect(a.totalKrw).toBe(631); // 457,500 × 1380 / 1e6 = 631.35
    expect(a.unpricedModels).toEqual(['my-custom-model']);
    expect(a.byService.find((s) => s.service === 'chatbot')?.traces).toBe(2);
    expect(a.hasTraceId).toBe(true);
    expect(a.insights).toHaveLength(3);
    expect(a.insights[2]?.title).toMatch(/단가표가 없는 모델 1개/);
  });

  it('필수 컬럼이 없으면 분석하지 않고 매핑을 요구', () => {
    const a = analyzeCsv('date,foo\n2026-12-01,1', { usdKrw: 1380 });
    expect(a.missingRequired).toEqual(['model', 'input_tokens', 'output_tokens']);
    expect(a.rowsAccepted).toBe(0);
  });

  it('수동 매핑으로 덮어쓸 수 있다', () => {
    const a = analyzeCsv('when,m,i,o\n2026-12-01,gpt-4o-mini,40000,8000', {
      usdKrw: 1380,
      mapping: { timestamp: 0, model: 1, input_tokens: 2, output_tokens: 3 },
    });
    expect(a.totalMicros).toBe(10_800);
  });
});

describe('trace_id 없는 파일은 호출 기준으로 표시', () => {
  const rows = (withTrace: boolean) =>
    [
      `timestamp,model,input_tokens,output_tokens,service${withTrace ? ',trace_id' : ''}`,
      `2026-12-01T10:00:00+09:00,gpt-4o,5000,1500,chatbot${withTrace ? ',t1' : ''}`,
      `2026-12-01T10:00:05+09:00,gpt-4o,5000,1500,chatbot${withTrace ? ',t1' : ''}`,
      `2026-12-01T11:00:00+09:00,gpt-4o-mini,1000,100,resume${withTrace ? ',t2' : ''}`,
    ].join('\n');
  it('trace_id가 있으면 업무로 묶고 「업무·건당」, 없으면 「호출·호출 1건」', () => {
    const a = analyzeCsv(rows(true), { usdKrw: 1380 });
    const b = analyzeCsv(rows(false), { usdKrw: 1380 });
    expect(a.hasTraceId).toBe(true);
    expect(b.hasTraceId).toBe(false);
    expect(a.byService.find((s) => s.service === 'chatbot')).toMatchObject({ calls: 2, traces: 1 });
    expect(b.byService.find((s) => s.service === 'chatbot')).toMatchObject({ calls: 2, traces: 2 });
    expect(a.insights[1]!.body).toMatch(/업무 1건 · 건당/);
    expect(b.insights[1]!.body).toMatch(/호출 2건 · 호출 1건 .*업무로 묶지 못함/);
  });
});

describe('단가 적용일', () => {
  it('지난달 행도 단가가 매칭된다(시드 적용일이 과거)', () => {
    const a = analyzeCsv('timestamp,model,input_tokens,output_tokens\n2026-11-15,gpt-4o,5000,1500', {
      usdKrw: 1380,
    });
    expect(a.unpricedCalls).toBe(0);
    expect(a.totalMicros).toBe(27_500);
  });
});

describe('어댑터: OpenAI 사용량 내보내기(버킷 집계)', () => {
  const csv = [
    'start_time,end_time,start_time_iso,end_time_iso,project_id,project_name,num_model_requests,input_tokens,output_tokens,input_cached_tokens,model,batch',
    '1796083200,1796169600,2026-12-01T00:00:00+00:00,2026-12-02T00:00:00+00:00,proj_a,support-bot,1000,5000000,1500000,1000000,gpt-4o-2024-08-06,false',
    '1796083200,1796169600,2026-12-01T00:00:00+00:00,2026-12-02T00:00:00+00:00,proj_b,translator,200,8000000,1600000,0,gpt-4o-mini,false',
    '1796083200,1796169600,2026-12-01T00:00:00+00:00,2026-12-02T00:00:00+00:00,proj_b,translator,0,0,0,0,gpt-4o-mini,false',
  ].join('\n');

  it('자동 판별 + 요청 수 가중 + input_tokens에서 캐시를 뺀다', () => {
    const a = analyzeCsv(csv, { usdKrw: 1380 });
    expect(a.adapterDetected).toBe('openai-usage');
    expect(a.adapter).toBe('openai-usage');
    expect(a.requests).toBe(1200); // 0건 행은 건너뜀
    expect(a.rowsAccepted).toBe(2);
    // gpt-4o: (5M−1M)×2.5 + 1M×1.25 + 1.5M×10 = 10,000,000 + 1,250,000 + 15,000,000 micros
    // gpt-4o-mini: 8M×0.15 + 1.6M×0.6 = 1,200,000 + 960,000
    expect(a.totalMicros).toBe(26_250_000 + 2_160_000);
    const sb = a.byService.find((s) => s.service === 'support-bot')!;
    expect(sb.traces).toBe(1000); // trace_id 없음 → 요청 1건 = 업무 1건
    expect(sb.calls).toBe(1000);
    expect(sb.unitKrw).toBeCloseTo((26_250_000 * 1380) / 1e6 / 1000, 6); // ≈ ₩36.2
    // 캐시 절감: 1M × (2.5 − 1.25) = 1,250,000 micros
    expect(a.cacheSavingMicros).toBe(1_250_000);
  });
});

describe('어댑터: Anthropic Console 내보내기', () => {
  const csv = [
    'usage_date_utc,model_version,api_key,workspace,usage_type,input_tokens,input_cache_write_5m,input_cache_write_1h,input_cache_read,output_tokens',
    '2026-12-01,claude-sonnet-4-5-20250929,key_a,resume,standard,50000,10000,1000,200000,16000',
  ].join('\n');

  it('input_tokens는 이미 비캐시 — 캐시 읽기를 빼지 않는다, 1시간 캐시 쓰기는 입력 단가 2배', () => {
    const a = analyzeCsv(csv, { usdKrw: 1380 });
    expect(a.adapterDetected).toBe('anthropic-console');
    const by = Object.fromEntries(a.mapping.map((m) => [m.column, m.header]));
    expect(by.cached_input_tokens).toBe('input_cache_read');
    expect(by.cache_write_tokens).toBe('input_cache_write_5m');
    expect(by.cache_write_1h_tokens).toBe('input_cache_write_1h');
    expect(by.service).toBe('workspace');
    // 50,000×3 + 200,000×0.3 + 10,000×3.75 + 1,000×6 + 16,000×15
    expect(a.totalMicros).toBe(150_000 + 60_000 + 37_500 + 6_000 + 240_000);
    expect(a.byModel[0]?.model).toBe('claude-sonnet-4-5');
  });

  it('같은 파일을 범용으로 강제하면 캐시를 이중으로 뺀다(어댑터가 왜 필요한지)', () => {
    const g = analyzeCsv(csv, { usdKrw: 1380, adapter: 'generic' });
    expect(g.totalMicros).toBeLessThan(analyzeCsv(csv, { usdKrw: 1380 }).totalMicros);
  });
});

describe('어댑터 판별', () => {
  it('범용 헤더는 generic', () => {
    expect(
      analyzeCsv('timestamp,model,input_tokens,output_tokens\n2026-12-01,gpt-4o,1,1', { usdKrw: 1380 })
        .adapter,
    ).toBe('generic');
  });
});

describe('요청 수가 없는 집계 파일', () => {
  it('Anthropic 일 집계(요청 수 없음)는 건당 원가를 만들지 않는다', () => {
    const a = analyzeCsv(
      'usage_date_utc,model_version,input_tokens,input_cache_read,output_tokens,workspace\n2026-12-01,claude-sonnet-4-5,50000,0,16000,resume',
      { usdKrw: 1380 },
    );
    expect(a.requestCountKnown).toBe(false);
    expect(a.byService[0]?.unitKrw).toBeNull();
    expect(a.totalMicros).toBe(390_000);
  });
});
