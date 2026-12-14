/**
 * CSV 즉시 분석(§3.2.2).
 * 파이프라인: 구분자 감지 → 헤더 정규화 → 어댑터 판별 → 매핑 제안 → 행 검증 → 단가 매칭 → 집계 → 인사이트 3개
 * 인코딩(UTF-8/CP949) 감지는 바이트를 다루는 호출부(API)에서 한다. 여기는 문자열만 받는다.
 *
 * 어댑터 3종 — 같은 "토큰" 컬럼이라도 의미가 다르다(이중 계산의 1번 원인):
 *  - generic           : 호출 1행. input_tokens는 캐시 포함으로 보고 cached를 뺀다.
 *  - openai-usage      : OpenAI 사용량 내보내기(버킷 집계). 1행 = 여러 요청(num_model_requests),
 *                        input_tokens는 캐시 포함 → input_cached_tokens를 뺀다.
 *  - anthropic-console : Anthropic Console 사용량 내보내기(일 집계). input_tokens는 이미 "비캐시",
 *                        캐시 쓰기(5분/1시간)·캐시 읽기가 별도 컬럼.
 * ⚠️ 콘솔 내보내기 컬럼명은 버전마다 바뀐다. 그래서 별칭을 넓게 받고, 자동 판별 실패를 정상 경로로 두며
 *    (수동 매핑 UI), 어댑터를 직접 고를 수 있게 한다.
 */

import { divRoundHalfUp, microsToKrw } from './money';
import { callCostMicros, normalizeModel, PriceBook } from './pricing';

export type CsvAdapter = 'generic' | 'openai-usage' | 'anthropic-console';

export const ADAPTER_LABEL: Record<CsvAdapter, string> = {
  generic: '범용(호출 1행)',
  'openai-usage': 'OpenAI 사용량 내보내기',
  'anthropic-console': 'Anthropic Console 내보내기',
};

export type CanonicalColumn =
  | 'timestamp'
  | 'model'
  | 'input_tokens'
  | 'output_tokens'
  | 'cached_input_tokens'
  | 'cache_write_tokens'
  | 'cache_write_1h_tokens'
  | 'requests'
  | 'service'
  | 'trace_id'
  | 'user_ref'
  | 'cost_usd'
  | 'status'
  | 'is_retry';

export const REQUIRED_COLUMNS: CanonicalColumn[] = ['timestamp', 'model', 'input_tokens', 'output_tokens'];

/** 공통 별칭 사전. 정규화된 헤더(소문자, 공백·하이픈·점→_) 기준, 앞쪽일수록 우선 */
export const COLUMN_ALIASES: Record<CanonicalColumn, string[]> = {
  timestamp: [
    'timestamp',
    'created_at',
    'date',
    'datetime',
    'time',
    'start_time_iso',
    'start_time',
    'usage_date_utc',
    'usage_date',
    'day',
    '사용일시',
    '일시',
    '날짜',
  ],
  model: ['model', 'model_name', 'model_id', 'model_version', 'snapshot_id', '모델', '모델명'],
  input_tokens: [
    'input_tokens',
    'prompt_tokens',
    'n_context_tokens_total',
    'uncached_input_tokens',
    'input_tokens_uncached',
    'input',
    '입력토큰',
    '입력_토큰',
  ],
  output_tokens: [
    'output_tokens',
    'completion_tokens',
    'n_generated_tokens_total',
    'output',
    '출력토큰',
    '출력_토큰',
  ],
  cached_input_tokens: [
    'cached_input_tokens',
    'input_cached_tokens',
    'cached_tokens',
    'cache_read_input_tokens',
    'input_cache_read',
    'cache_read_tokens',
    'cache_read',
    '캐시토큰',
  ],
  cache_write_tokens: [
    'cache_write_tokens',
    'cache_creation_input_tokens',
    'input_cache_write_5m',
    'cache_write_5m',
    'cache_creation_5m',
    'ephemeral_5m_input_tokens',
    'cache_write',
  ],
  cache_write_1h_tokens: [
    'input_cache_write_1h',
    'cache_write_1h',
    'cache_creation_1h',
    'ephemeral_1h_input_tokens',
  ],
  requests: ['num_model_requests', 'n_requests', 'requests', 'request_count', 'num_requests', '요청수'],
  service: [
    'service',
    'feature',
    'project_name',
    'project',
    'workspace',
    'workspace_name',
    'api_key_name',
    'app',
    '서비스',
  ],
  trace_id: ['trace_id', 'traceid', 'request_group', 'session_id', '업무id'],
  user_ref: ['user_ref', 'user_hash', 'user_id_hash'],
  cost_usd: ['cost_usd', 'cost', 'amount', 'amount_usd', 'amount_value', 'usd', '비용'],
  status: ['status', 'result', '상태'],
  is_retry: ['is_retry', 'retry', '재시도'],
};

/** 어댑터별 의미 규칙 */
interface AdapterRule {
  /** input_tokens에 캐시 읽기 토큰이 포함돼 있는가 */
  cachedIncludedInInput: boolean;
  /** 1행이 여러 요청의 집계인가 */
  aggregated: boolean;
}

const RULES: Record<CsvAdapter, AdapterRule> = {
  generic: { cachedIncludedInInput: true, aggregated: false },
  'openai-usage': { cachedIncludedInInput: true, aggregated: true },
  'anthropic-console': { cachedIncludedInInput: false, aggregated: true },
};

export function normalizeHeader(h: string): string {
  return h
    .replace(/^﻿/, '')
    .trim()
    .toLowerCase()
    .replace(/[\s\-./]+/g, '_')
    .replace(/[()]/g, '');
}

/** 헤더 모양으로 어댑터 판별 */
export function detectAdapter(headers: readonly string[]): CsvAdapter {
  const h = new Set(headers.map(normalizeHeader));
  const has = (...ks: string[]) => ks.some((k) => h.has(k));
  if (
    has(
      'cache_creation_input_tokens',
      'input_cache_write_5m',
      'input_cache_write_1h',
      'input_cache_read',
      'cache_read_input_tokens',
      'uncached_input_tokens',
      'input_tokens_uncached',
    ) ||
    (has('model_version') && has('usage_date_utc'))
  ) {
    return 'anthropic-console';
  }
  if (
    has('num_model_requests', 'input_cached_tokens', 'n_context_tokens_total') ||
    (has('project_id') && has('start_time') && has('input_tokens'))
  ) {
    return 'openai-usage';
  }
  return 'generic';
}

/** RFC4180 수준 파서(따옴표, 이스케이프 "" , CRLF) */
export function parseCsv(text: string, delimiter?: string): string[][] {
  const d = delimiter ?? detectDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i] as string;
    if (inQuotes) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += ch;
      continue;
    }
    if (ch === '"') inQuotes = true;
    else if (ch === d) {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

export function detectDelimiter(text: string): ',' | '\t' | ';' {
  const first = text.split(/\r?\n/, 1)[0] ?? '';
  const counts: [',' | '\t' | ';', number][] = [
    [',', (first.match(/,/g) ?? []).length],
    ['\t', (first.match(/\t/g) ?? []).length],
    [';', (first.match(/;/g) ?? []).length],
  ];
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0]![1] > 0 ? counts[0]![0] : ',';
}

export interface MappingSuggestion {
  column: CanonicalColumn;
  /** 원본 헤더 인덱스(-1 = 없음) */
  index: number;
  header: string | null;
  confidence: number;
}

/** 헤더 → 표준 컬럼 매핑 제안. 정확 일치 ~1.0, 부분 일치 0.6 */
export function suggestMapping(headers: readonly string[]): MappingSuggestion[] {
  const norm = headers.map(normalizeHeader);
  const used = new Set<number>();
  // 구체적인 컬럼부터 먼저 잡는다(예: input_cached_tokens가 input_tokens로 부분 일치되지 않게)
  const order: CanonicalColumn[] = [
    'cache_write_1h_tokens',
    'cache_write_tokens',
    'cached_input_tokens',
    'requests',
    'timestamp',
    'model',
    'input_tokens',
    'output_tokens',
    'service',
    'trace_id',
    'user_ref',
    'cost_usd',
    'status',
    'is_retry',
  ];
  const out = new Map<CanonicalColumn, MappingSuggestion>();
  // 1차: 정확 일치만
  for (const column of order) {
    const aliases = COLUMN_ALIASES[column];
    let best = { index: -1, confidence: 0 };
    norm.forEach((h, i) => {
      if (used.has(i)) return;
      const exact = aliases.indexOf(h);
      if (exact >= 0) {
        const c = 1 - exact * 0.01;
        if (c > best.confidence) best = { index: i, confidence: c };
      }
    });
    if (best.index >= 0) used.add(best.index);
    out.set(column, {
      column,
      index: best.index,
      header: best.index >= 0 ? (headers[best.index] ?? null) : null,
      confidence: best.confidence,
    });
  }
  // 2차: 비어 있는 컬럼만 부분 일치
  for (const column of order) {
    const cur = out.get(column)!;
    if (cur.index >= 0) continue;
    const i = norm.findIndex(
      (h, idx) => !used.has(idx) && COLUMN_ALIASES[column].some((a) => a.length > 3 && h.includes(a)),
    );
    if (i >= 0) {
      used.add(i);
      out.set(column, { column, index: i, header: headers[i] ?? null, confidence: 0.6 });
    }
  }
  return (Object.keys(COLUMN_ALIASES) as CanonicalColumn[]).map((c) => out.get(c)!);
}

export type ColumnMap = Partial<Record<CanonicalColumn, number>>;

export interface CsvRowError {
  line: number;
  reason: string;
  raw: string[];
}

/** 저장용 행 단위 기록(analyzeCsv의 collect 옵션). 합계 행이면 requests > 1 */
export interface UsageRecord {
  /** ISO 시각(UTC) */
  ts: string;
  model: string;
  provider: string | null;
  /** 캐시 제외 입력 토큰 */
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  /** 이 행이 나타내는 요청(업무) 수 */
  requests: number;
  service: string;
  traceId: string | null;
  userRef: string | null;
  status: 'ok' | 'error';
  isRetry: boolean;
  /** 우리 단가표로 계산한 금액(행 전체). 단가 미등록이면 0 */
  micros: number;
  priced: boolean;
}

export interface CsvAnalysis {
  adapter: CsvAdapter;
  adapterDetected: CsvAdapter;
  delimiter: string;
  headers: string[];
  mapping: MappingSuggestion[];
  /** 신뢰도 <0.8 이거나 누락된 필수 컬럼 — 사용자에게 물어볼 것 */
  needsConfirmation: CanonicalColumn[];
  missingRequired: CanonicalColumn[];
  rowsTotal: number;
  rowsAccepted: number;
  /** 집계 행이면 요청 수 합, 아니면 행 수 */
  requests: number;
  /** 집계 파일인데 요청 수 컬럼이 없으면 false → 건당 원가를 계산하지 않는다 */
  requestCountKnown: boolean;
  rejected: CsvRowError[];
  hasTraceId: boolean;
  period: { from: string; to: string } | null;
  totalKrw: number;
  totalMicros: number;
  unpricedCalls: number;
  unpricedModels: string[];
  /** CSV에 비용 컬럼이 있으면 우리 계산과 비교 */
  reportedMicros: number | null;
  /** 캐시 읽기 토큰이 아낀 금액(캐시 없었으면 냈을 입력 단가 − 실제 캐시 단가) */
  cacheSavingMicros: number;
  byModel: { model: string; label: string; calls: number; micros: number; krw: number; share: number }[];
  byService: {
    service: string;
    calls: number;
    traces: number;
    micros: number;
    krw: number;
    unitKrw: number | null;
    share: number;
  }[];
  byMonth: { month: string; krw: number }[];
  leak: { retryMicros: number; errorMicros: number; share: number } | null;
  insights: { title: string; body: string; tone: 'neutral' | 'warn' | 'loss' }[];
  /** collect: true일 때만 — 내 워크스페이스에 저장할 행 */
  records?: UsageRecord[];
}

const MAX_REJECT_SAMPLES = 200;

export function analyzeCsv(
  text: string,
  opts: {
    usdKrw: number;
    priceBook?: PriceBook;
    mapping?: ColumnMap;
    fileName?: string;
    adapter?: CsvAdapter;
    /** 저장용 행 단위 기록도 돌려준다 */
    collect?: boolean;
  },
): CsvAnalysis {
  const records: UsageRecord[] | undefined = opts.collect ? [] : undefined;
  const book = opts.priceBook ?? new PriceBook();
  const delimiter = detectDelimiter(text);
  const rows = parseCsv(text, delimiter);
  const headers = rows[0] ?? [];
  const adapterDetected = detectAdapter(headers);
  const adapter = opts.adapter ?? adapterDetected;
  const rule = RULES[adapter];
  const mapping = suggestMapping(headers);
  const col: ColumnMap = {};
  for (const m of mapping) if (m.index >= 0) col[m.column] = m.index;
  Object.assign(col, opts.mapping ?? {});

  const requestCountKnown = !rule.aggregated || (col.requests !== undefined && col.requests >= 0);
  const missingRequired = REQUIRED_COLUMNS.filter((c) => col[c] === undefined || col[c] === -1);
  const needsConfirmation = mapping
    .filter(
      (m) => (REQUIRED_COLUMNS.includes(m.column) && m.index < 0) || (m.index >= 0 && m.confidence < 0.8),
    )
    .map((m) => m.column);

  const defaultService = (opts.fileName ?? 'uploaded').replace(/\.[^.]+$/, '');
  const rejected: CsvRowError[] = [];
  let accepted = 0;
  let requests = 0;
  let minTs = '';
  let maxTs = '';
  let totalMicros = 0;
  let reported = 0;
  let hasReported = false;
  let unpriced = 0;
  let retryMicros = 0;
  let errorMicros = 0;
  let cacheSaving = 0;
  let hasLeakCols = false;
  const unpricedModels = new Set<string>();
  const byModel = new Map<string, { calls: number; micros: number }>();
  const byService = new Map<
    string,
    { calls: number; traces: Set<string>; synthetic: number; micros: number }
  >();
  const byMonth = new Map<string, number>();

  if (missingRequired.length === 0) {
    for (let r = 1; r < rows.length; r++) {
      const raw = rows[r] as string[];
      const get = (c: CanonicalColumn) => {
        const i = col[c];
        return i === undefined || i < 0 ? undefined : (raw[i] ?? '').trim();
      };
      const reject = (reason: string) => {
        rejected.push({ line: r + 1, reason, raw: rejected.length < MAX_REJECT_SAMPLES ? raw : [] });
      };
      const tsRaw = get('timestamp') ?? '';
      const ts = parseTimestamp(tsRaw);
      if (!ts) {
        reject(`날짜 형식을 읽을 수 없음: "${tsRaw}"`);
        continue;
      }
      const modelRaw = get('model') ?? '';
      if (!modelRaw) {
        reject('모델명이 비어 있음');
        continue;
      }
      const inTok = toInt(get('input_tokens'));
      const outTok = toInt(get('output_tokens'));
      if (inTok === null || outTok === null) {
        reject('토큰 수가 0 이상 정수가 아님');
        continue;
      }
      const cachedTok = toInt(get('cached_input_tokens')) ?? 0;
      const write5m = toInt(get('cache_write_tokens')) ?? 0;
      const write1h = toInt(get('cache_write_1h_tokens')) ?? 0;
      const reqRaw = get('requests');
      const reqN = rule.aggregated || reqRaw !== undefined ? Math.max(1, toInt(reqRaw) ?? 1) : 1;
      // 요청 0건짜리 집계 행(토큰도 0)은 건너뛴다
      if (reqRaw !== undefined && toInt(reqRaw) === 0 && inTok === 0 && outTok === 0) continue;

      const model = normalizeModel(modelRaw);
      const price = book.find(model, ts.slice(0, 10));
      accepted++;
      requests += reqN;
      if (!minTs || ts < minTs) minTs = ts;
      if (!maxTs || ts > maxTs) maxTs = ts;
      const svc = get('service') || defaultService;
      const traceId = get('trace_id');
      const costRaw = get('cost_usd');
      if (costRaw !== undefined && costRaw !== '' && Number.isFinite(Number(costRaw.replace(/[$,]/g, '')))) {
        hasReported = true;
        reported += Math.round(Number(costRaw.replace(/[$,]/g, '')) * 1_000_000);
      }
      const uncached = rule.cachedIncludedInInput ? Math.max(0, inTok - cachedTok) : inTok;
      const statusRaw = (get('status') ?? '').toLowerCase();
      const retryRaw = (get('is_retry') ?? '').toLowerCase();
      const rec: UsageRecord | null = records
        ? {
            ts,
            model,
            provider: price?.provider ?? null,
            inputTokens: uncached,
            outputTokens: outTok,
            cachedInputTokens: cachedTok,
            cacheWriteTokens: write5m + write1h,
            requests: reqN,
            service: svc,
            traceId: traceId || null,
            userRef: get('user_ref') || null,
            status: statusRaw && !['ok', 'success', 'succeeded', '200'].includes(statusRaw) ? 'error' : 'ok',
            isRetry: ['true', '1', 'y', 'yes'].includes(retryRaw),
            micros: 0,
            priced: Boolean(price),
          }
        : null;
      if (rec) records!.push(rec);
      if (!price) {
        unpriced += reqN;
        unpricedModels.add(model);
        continue;
      }
      let micros = callCostMicros(
        {
          inputTokens: uncached,
          outputTokens: outTok,
          cachedInputTokens: cachedTok,
          cacheWriteTokens: write5m,
        },
        price,
      );
      // 1시간 캐시 쓰기는 기본 입력 단가의 2배(Anthropic) — 단가표에 별도 컬럼이 없어 여기서 계산
      if (write1h > 0) micros += divRoundHalfUp(write1h * price.inputMicro * 2, 1_000_000);
      if (cachedTok > 0)
        cacheSaving += divRoundHalfUp(
          cachedTok * (price.inputMicro - (price.cachedInputMicro ?? price.inputMicro)),
          1_000_000,
        );
      totalMicros += micros;
      if (rec) rec.micros = micros;
      const m = byModel.get(model) ?? { calls: 0, micros: 0 };
      m.calls += reqN;
      m.micros += micros;
      byModel.set(model, m);
      const s = byService.get(svc) ?? { calls: 0, traces: new Set<string>(), synthetic: 0, micros: 0 };
      s.calls += reqN;
      if (traceId) s.traces.add(traceId);
      else s.synthetic += reqN; // trace_id 없으면 호출 1건 = 업무 1건
      s.micros += micros;
      byService.set(svc, s);
      const month = ts.slice(0, 7);
      byMonth.set(month, (byMonth.get(month) ?? 0) + micros);
      const status = (get('status') ?? '').toLowerCase();
      const retry = (get('is_retry') ?? '').toLowerCase();
      if (status || retry) hasLeakCols = true;
      if (['true', '1', 'y', 'yes'].includes(retry)) retryMicros += micros;
      else if (status && !['ok', 'success', 'succeeded', '200'].includes(status)) errorMicros += micros;
    }
  }

  const k = (micros: number) => microsToKrw(micros, opts.usdKrw);
  const modelRows = [...byModel.entries()]
    .map(([model, v]) => ({
      model,
      label: book.label(model),
      calls: v.calls,
      micros: v.micros,
      krw: k(v.micros),
      share: totalMicros ? v.micros / totalMicros : 0,
    }))
    .sort((a, b) => b.micros - a.micros);
  const serviceRows = [...byService.entries()]
    .map(([service, v]) => {
      const traces = v.traces.size + v.synthetic;
      return {
        service,
        calls: v.calls,
        traces,
        micros: v.micros,
        krw: k(v.micros),
        unitKrw: traces && requestCountKnown ? (v.micros * opts.usdKrw) / 1e6 / traces : null,
        share: totalMicros ? v.micros / totalMicros : 0,
      };
    })
    .sort((a, b) => b.micros - a.micros);
  const monthRows = [...byMonth.entries()].sort().map(([month, micros]) => ({ month, krw: k(micros) }));

  const hasTraceId = col.trace_id !== undefined && col.trace_id >= 0;
  const leak = hasLeakCols
    ? { retryMicros, errorMicros, share: totalMicros ? (retryMicros + errorMicros) / totalMicros : 0 }
    : null;

  const analysis: CsvAnalysis = {
    adapter,
    adapterDetected,
    delimiter,
    headers,
    mapping,
    needsConfirmation,
    missingRequired,
    rowsTotal: Math.max(rows.length - 1, 0),
    rowsAccepted: accepted,
    requests,
    requestCountKnown,
    rejected,
    hasTraceId,
    period: minTs ? { from: minTs.slice(0, 10), to: maxTs.slice(0, 10) } : null,
    totalKrw: k(totalMicros),
    totalMicros,
    unpricedCalls: unpriced,
    unpricedModels: [...unpricedModels],
    reportedMicros: hasReported ? reported : null,
    cacheSavingMicros: cacheSaving,
    byModel: modelRows,
    byService: serviceRows,
    byMonth: monthRows,
    leak,
    insights: [],
    ...(records ? { records } : {}),
  };
  analysis.insights = buildInsights(analysis, opts.usdKrw);
  return analysis;
}

/** 인사이트 3개 규칙(고정) */
function buildInsights(a: CsvAnalysis, usdKrw: number): CsvAnalysis['insights'] {
  const out: CsvAnalysis['insights'] = [];
  const won = (n: number) => `₩${Math.round(n).toLocaleString('ko-KR')}`;
  // ① 총액과 전월 대비
  const last = a.byMonth.at(-1);
  const prev = a.byMonth.at(-2);
  if (last) {
    const diff =
      prev && prev.krw > 0 ? ` (전월 대비 ${fmtSigned(((last.krw - prev.krw) / prev.krw) * 100)}%)` : '';
    out.push({
      title: `${last.month.replace('-', '년 ')}월 총 AI 원가 ${won(last.krw)}`,
      body: `파일 전체 ${won(a.totalKrw)} · ${a.requestCountKnown ? `요청 ${a.requests.toLocaleString('ko-KR')}건` : `${a.rowsAccepted.toLocaleString('ko-KR')}행(요청 수 없음)`}${diff}. 우리 단가표(정가) 기준 추정입니다.`,
      tone: 'neutral',
    });
  }
  // ② 가장 비싼 서비스/모델
  const topModel = a.byModel[0];
  const topSvc = a.byService[0];
  if (topSvc && a.byService.length > 1) {
    out.push({
      title: `가장 비싼 서비스: ${topSvc.service} (${Math.round(topSvc.share * 100)}%)`,
      body: a.requestCountKnown
        ? a.hasTraceId
          ? `${won(topSvc.krw)} · 업무 ${topSvc.traces.toLocaleString('ko-KR')}건${topSvc.unitKrw !== null ? ` · 건당 ${won(topSvc.unitKrw)}` : ''}`
          : `${won(topSvc.krw)} · 호출 ${topSvc.traces.toLocaleString('ko-KR')}건${topSvc.unitKrw !== null ? ` · 호출 1건 ${won(topSvc.unitKrw)}` : ''}(trace_id가 없어 업무로 묶지 못함)`
        : `${won(topSvc.krw)} · 요청 수 컬럼이 없어 건당 원가는 계산하지 않았습니다`,
      tone: topSvc.share > 0.5 ? 'warn' : 'neutral',
    });
  } else if (topModel) {
    out.push({
      title: `가장 비싼 모델: ${topModel.label} (${Math.round(topModel.share * 100)}%)`,
      body: `${won(topModel.krw)} · 요청 ${topModel.calls.toLocaleString('ko-KR')}건`,
      tone: topModel.share > 0.7 ? 'warn' : 'neutral',
    });
  }
  // ③ 단가 미등록 > 누수 > 청구 대조 > 캐시 절감 > 안내
  if (a.unpricedModels.length > 0) {
    out.push({
      title: `단가표가 없는 모델 ${a.unpricedModels.length}개`,
      body: `${a.unpricedModels.slice(0, 3).join(', ')} — ${a.unpricedCalls.toLocaleString('ko-KR')}건은 금액에 포함하지 않았습니다(0원 처리 안 함).`,
      tone: 'warn',
    });
  } else if (a.leak && a.leak.share > 0) {
    const leakKrw = ((a.leak.retryMicros + a.leak.errorMicros) * usdKrw) / 1e6;
    out.push({
      title: `이 중 ${Math.round(a.leak.share * 1000) / 10}%는 재시도·실패로 나간 돈입니다`,
      body: `${won(leakKrw)} — 재시도·오류 호출도 청구됩니다.`,
      tone: 'loss',
    });
  } else if (a.reportedMicros !== null && a.totalMicros > 0) {
    const d = ((a.totalMicros - a.reportedMicros) / Math.max(a.reportedMicros, 1)) * 100;
    out.push({
      title: `파일의 비용 컬럼과 우리 계산 차이 ${fmtSigned(d)}%`,
      body:
        Math.abs(d) <= 3
          ? '합격선(±3%) 안입니다.'
          : '±3%를 넘습니다. 할인·캐시 단가·청구 전용 항목을 확인하세요.',
      tone: Math.abs(d) <= 3 ? 'neutral' : 'warn',
    });
  } else if (a.cacheSavingMicros > 0) {
    out.push({
      title: `프롬프트 캐시로 ${won((a.cacheSavingMicros * usdKrw) / 1e6)} 절감`,
      body: '캐시 읽기 토큰을 정가 입력 단가로 냈다면 들었을 금액과의 차이입니다.',
      tone: 'neutral',
    });
  } else {
    out.push({
      title: '재시도·중단 비용은 아직 보이지 않습니다',
      body: 'status·is_retry 컬럼이 있거나 SDK를 연결하면 누수 비용을 분리합니다.',
      tone: 'neutral',
    });
  }
  return out;
}

function fmtSigned(x: number): string {
  const r = Math.round(x * 10) / 10;
  return `${r > 0 ? '+' : ''}${r}`;
}

function toInt(v: string | undefined): number | null {
  if (v === undefined || v === '') return null;
  const n = Number(v.replace(/,/g, ''));
  return Number.isInteger(n) && n >= 0 ? n : null;
}

/** ISO, 'YYYY-MM-DD HH:mm', 'YYYY.MM.DD', 유닉스 초/밀리초 → ISO 문자열(UTC) */
export function parseTimestamp(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  if (/^\d{10}$/.test(s)) return new Date(Number(s) * 1000).toISOString();
  if (/^\d{13}$/.test(s)) return new Date(Number(s)).toISOString();
  const t = s.replace(/\./g, '-').replace(/-$/, '').replace(' ', 'T');
  const d = new Date(/^\d{4}-\d{1,2}-\d{1,2}$/.test(t) ? `${t}T00:00:00Z` : t);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
