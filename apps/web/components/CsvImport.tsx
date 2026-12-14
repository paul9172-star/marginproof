'use client';

import {
  ADAPTER_LABEL,
  type CanonicalColumn,
  type ColumnMap,
  type CsvAdapter,
  type CsvAnalysis,
} from '@marginproof/core';
import { Badge, cx, exactWon, num, pct, Table, Td, Th, won } from '@marginproof/ui';
import { Download, FileSpreadsheet, Upload } from 'lucide-react';
import { useRef, useState } from 'react';

type Result = CsvAnalysis & { encoding: string; fileName: string; ms: number };

const COL_LABEL: Record<CanonicalColumn, string> = {
  timestamp: '시각 *',
  model: '모델 *',
  input_tokens: '입력 토큰 *',
  output_tokens: '출력 토큰 *',
  cached_input_tokens: '캐시 읽기 토큰',
  cache_write_tokens: '캐시 쓰기 토큰(5분)',
  cache_write_1h_tokens: '캐시 쓰기 토큰(1시간)',
  requests: '요청 수(집계 행)',
  service: '서비스',
  trace_id: 'trace_id(업무 묶음)',
  user_ref: 'user_ref(HMAC)',
  cost_usd: '비용(USD, 검증용)',
  status: '상태',
  is_retry: '재시도 여부',
};

export function CsvImport({ mode = 'demo' }: { mode?: 'demo' | 'workspace' }) {
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [res, setRes] = useState<Result | null>(null);
  const [mapping, setMapping] = useState<ColumnMap>({});
  const [drag, setDrag] = useState(false);
  const [adapter, setAdapter] = useState<CsvAdapter | ''>('');
  const input = useRef<HTMLInputElement>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<{ ok: boolean; text: string } | null>(null);

  /** 화면에서 확인한 매핑·어댑터 그대로 내 워크스페이스에 저장 */
  async function save() {
    if (!file) return;
    setSaving(true);
    setSaved(null);
    const fd = new FormData();
    fd.append('file', file);
    if (Object.keys(mapping).length) fd.append('mapping', JSON.stringify(mapping));
    if (adapter) fd.append('adapter', adapter);
    const r = await fetch('/api/v1/workspace/usage', { method: 'POST', body: fd });
    const j = (await r.json().catch(() => ({}))) as {
      ok?: boolean;
      error?: string;
      tasks?: number;
      services?: string[];
      period?: { from: string; to: string } | null;
      droppedUserRefs?: number;
      unpricedCalls?: number;
    };
    setSaving(false);
    if (!r.ok || !j.ok) {
      setSaved({ ok: false, text: j.error ?? '저장하지 못했습니다' });
      return;
    }
    const notes = [
      j.droppedUserRefs ? `64자 해시가 아닌 user_ref ${num(j.droppedUserRefs)}건은 저장하지 않음` : '',
      j.unpricedCalls
        ? `단가 미등록 ${num(j.unpricedCalls)}건 — 설정 → 단가표에서 모델을 추가한 뒤 「비용 다시 계산」`
        : '',
    ].filter(Boolean);
    setSaved({
      ok: true,
      text: `${res?.hasTraceId ? '' : '호출 기준 · '}업무 ${num(j.tasks ?? 0)}건 저장(${j.period?.from} ~ ${j.period?.to}) · 서비스 ${j.services?.join(', ')}${notes.length ? ` · ${notes.join(' · ')}` : ''}`,
    });
  }

  async function analyze(f: File, map?: ColumnMap, forceAdapter?: CsvAdapter | '') {
    setBusy(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append('file', f);
      if (map && Object.keys(map).length) fd.append('mapping', JSON.stringify(map));
      const ad = forceAdapter ?? adapter;
      if (ad) fd.append('adapter', ad);
      const r = await fetch('/api/v1/imports', { method: 'POST', body: fd });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? '분석 실패');
      setRes(j as Result);
      setFile(f);
      if (!map) setMapping({});
      if (forceAdapter === undefined && !map) setAdapter('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function trySample(format: 'generic' | 'openai' | 'anthropic' = 'generic') {
    const r = await fetch(`/api/v1/imports/sample?format=${format}`);
    const blob = await r.blob();
    const name = {
      generic: 'marginproof-sample-usage.csv',
      openai: 'openai-usage-export-sample.csv',
      anthropic: 'anthropic-console-usage-sample.csv',
    }[format];
    setAdapter('');
    await analyze(new File([blob], name, { type: 'text/csv' }), undefined, '');
  }

  function downloadRejected() {
    if (!res) return;
    const lines = [
      ['line', 'reason', ...res.headers].join(','),
      ...res.rejected.map((x) =>
        [x.line, `"${x.reason.replace(/"/g, '""')}"`, ...x.raw.map((c) => `"${c.replace(/"/g, '""')}"`)].join(
          ',',
        ),
      ),
    ];
    const url = URL.createObjectURL(new Blob([`﻿${lines.join('\n')}`], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'rejected-rows.csv';
    a.click();
    URL.revokeObjectURL(url);
  }

  const toneCls = { neutral: 'border-line', warn: 'border-amber-300', loss: 'border-red-300' } as const;

  return (
    <div className="space-y-6">
      {/* biome-ignore lint/a11y/noStaticElementInteractions: 드래그앤드롭은 보조 수단 — 키보드 사용자는 아래 「파일 선택」 버튼을 쓴다 */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          const f = e.dataTransfer.files[0];
          if (f) void analyze(f);
        }}
        className={cx(
          'rounded-lg border-2 border-dashed px-4 py-10 sm:px-6 text-center transition-colors',
          drag ? 'border-accent bg-blue-50/50' : 'border-line bg-white',
        )}
      >
        <FileSpreadsheet className="mx-auto size-8 text-slate-400" strokeWidth={1.5} aria-hidden />
        <div className="mt-3 text-[15px] font-semibold">
          OpenAI·Anthropic 사용량 CSV 또는 범용 CSV를 끌어다 놓으세요
        </div>
        <div className="mt-1 text-[13px] text-muted">
          가입 없이 바로 분석 · UTF-8/CP949 자동 감지 · 20MB 이하 · 서버에 저장하지 않습니다
        </div>
        <div className="mt-5 flex flex-wrap justify-center gap-2">
          <button
            type="button"
            onClick={() => input.current?.click()}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-ink px-4 text-[13px] font-semibold text-white hover:bg-slate-800"
          >
            <Upload className="size-3.5" aria-hidden /> 파일 선택
          </button>
          <button
            type="button"
            onClick={() => void trySample()}
            className="inline-flex h-9 items-center rounded-lg border border-line px-4 text-[13px] hover:bg-slate-50"
          >
            샘플 CSV로 해보기
          </button>
          <button
            type="button"
            onClick={() => void trySample('openai')}
            className="inline-flex h-9 items-center rounded-lg border border-line px-3 text-[13px] text-slate-600 hover:bg-slate-50"
          >
            OpenAI 내보내기 샘플
          </button>
          <button
            type="button"
            onClick={() => void trySample('anthropic')}
            className="inline-flex h-9 items-center rounded-lg border border-line px-3 text-[13px] text-slate-600 hover:bg-slate-50"
          >
            Anthropic 내보내기 샘플
          </button>
          <a
            href="/api/v1/imports/sample"
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line px-3 text-[13px] text-muted hover:bg-slate-50"
          >
            <Download className="size-3.5" aria-hidden /> 샘플 받기
          </a>
        </div>
        <input
          ref={input}
          type="file"
          accept=".csv,.tsv,text/csv"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void analyze(f);
            e.target.value = '';
          }}
        />
        {busy && <div className="mt-4 text-[13px] text-accent">분석 중…</div>}
        {error && <div className="mt-4 text-[13px] text-loss">{error}</div>}
      </div>

      {res && (
        <>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-[13px] text-muted">
            <span className="font-semibold text-ink">{res.fileName}</span>
            <span>
              {num(res.rowsAccepted)} / {num(res.rowsTotal)}행 반영 · 요청 {num(res.requests)}건
            </span>
            {res.period && (
              <span>
                기간 {res.period.from} ~ {res.period.to}
              </span>
            )}
            <span>인코딩 {res.encoding.toUpperCase()}</span>
            <label className="inline-flex items-center gap-1.5">
              어댑터
              <select
                value={adapter || res.adapter}
                onChange={(e) => {
                  const v = e.target.value as CsvAdapter;
                  setAdapter(v);
                  if (file) void analyze(file, mapping, v);
                }}
                className="h-7 rounded-md border border-line bg-white px-2 text-[12px] text-ink"
                aria-label="CSV 어댑터"
              >
                {(Object.keys(ADAPTER_LABEL) as CsvAdapter[]).map((k) => (
                  <option key={k} value={k}>
                    {ADAPTER_LABEL[k]}
                    {k === res.adapterDetected ? ' (자동 판별)' : ''}
                  </option>
                ))}
              </select>
            </label>
            <span>{res.ms}ms</span>
            {res.rejected.length > 0 && (
              <button
                type="button"
                onClick={downloadRejected}
                className="text-loss underline-offset-2 hover:underline"
              >
                거부 {num(res.rejected.length)}행 사유 받기
              </button>
            )}
          </div>

          {res.missingRequired.length === 0 && !res.hasTraceId && res.requestCountKnown && (
            <div
              role="note"
              className="rounded-lg border border-amber-200 bg-amber-50/70 px-5 py-3 text-[13px] leading-relaxed text-amber-900"
            >
              <b className="font-semibold">이 파일은 '호출 1건 = 업무 1건'으로 셉니다.</b> trace_id(업무 묶음)
              컬럼이 없어서 여러 번 호출한 업무를 하나로 묶을 수 없습니다. 아래 「업무」는 사실상 호출 수이고,
              「건당 원가」는 호출 1건 원가입니다. 한 업무에 AI를 여러 번 부르는 기능이면 실제 업무 1건 원가는
              이보다 높습니다 — 정확한 값은{' '}
              <a
                href="/guide#3-4-여러-번-호출-업무-1건-가장-중요"
                className="font-semibold underline underline-offset-2"
              >
                SDK·수집 API로 traceId
              </a>
              를 보내면 나옵니다. 저장한 뒤에도 서비스 화면에 「호출 기준」 표시가 붙습니다.
            </div>
          )}

          {res.missingRequired.length === 0 && (
            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-canvas px-5 py-3 text-[13px]">
              {mode === 'workspace' ? (
                <>
                  <button
                    type="button"
                    onClick={save}
                    disabled={saving || !file || !res.requestCountKnown}
                    className="inline-flex h-9 items-center rounded-lg bg-ink px-4 text-[13px] font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    {saving ? '저장 중…' : '내 워크스페이스에 저장'}
                  </button>
                  <span className="text-muted">
                    {res.requestCountKnown
                      ? '저장하면 전사 종합·서비스·적자 유저 화면에 반영됩니다. 같은 파일은 두 번 저장되지 않고, 설정 → CSV 기록에서 되돌릴 수 있습니다.'
                      : '합계 파일인데 요청 수 컬럼이 없어 저장할 수 없습니다(업무 1건 원가를 계산할 수 없음). 매핑에서 요청 수를 고르세요.'}
                  </span>
                  {saved && (
                    <span className={saved.ok ? 'w-full text-positive' : 'w-full text-loss'}>
                      {saved.text}
                      {saved.ok && (
                        <>
                          {' '}
                          <a href="/overview" className="font-semibold underline underline-offset-2">
                            전사 종합 보기
                          </a>
                        </>
                      )}
                    </span>
                  )}
                </>
              ) : (
                <span className="text-muted">
                  지금은 분석만 했고 저장하지 않았습니다. 왼쪽 위에서 「내 데이터」로 전환하면 이 결과를 내
                  워크스페이스에 저장할 수 있습니다.
                </span>
              )}
            </div>
          )}

          {res.missingRequired.length > 0 ? (
            <div className="rounded-lg border border-amber-300 bg-amber-50 px-5 py-4 text-[13px] text-amber-800">
              필수 컬럼을 찾지 못했습니다: {res.missingRequired.map((c) => COL_LABEL[c]).join(', ')}. 아래
              매핑에서 직접 고른 뒤 다시 분석하세요. (자동 인식 실패는 정상 경로입니다 — 콘솔 내보내기 형식은
              버전마다 바뀝니다.)
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
              {res.insights.map((x, i) => (
                <div key={i} className={cx('rounded-lg border bg-white px-5 py-4', toneCls[x.tone])}>
                  <div className="text-[11px] font-medium text-muted">인사이트 {i + 1}</div>
                  <div className={cx('mt-1 text-[15px] font-semibold', x.tone === 'loss' && 'text-loss')}>
                    {x.title}
                  </div>
                  <div className="mt-1.5 text-[13px] leading-relaxed text-muted">{x.body}</div>
                </div>
              ))}
            </div>
          )}

          <div className="grid grid-cols-1 gap-6 xl:grid-cols-5">
            <section className="rounded-lg border border-line bg-white xl:col-span-2">
              <header className="flex items-center justify-between px-6 pt-5 pb-3">
                <h2 className="text-[15px] font-semibold">컬럼 매핑</h2>
                {Object.keys(mapping).length > 0 && file && (
                  <button
                    type="button"
                    onClick={() => void analyze(file, mapping, adapter)}
                    className="rounded-md bg-ink px-3 py-1.5 text-[12px] font-semibold text-white"
                  >
                    매핑 적용해 다시 분석
                  </button>
                )}
              </header>
              <Table>
                <thead>
                  <tr>
                    <Th>표준 컬럼</Th>
                    <Th>파일 헤더</Th>
                    <Th align="right">신뢰도</Th>
                  </tr>
                </thead>
                <tbody>
                  {res.mapping.map((m) => {
                    const ask = res.needsConfirmation.includes(m.column);
                    const cur = mapping[m.column] ?? m.index;
                    return (
                      <tr key={m.column} className={ask ? 'bg-amber-50/50' : ''}>
                        <Td className="font-medium">{COL_LABEL[m.column]}</Td>
                        <Td>
                          <select
                            value={cur}
                            onChange={(e) =>
                              setMapping((x) => ({ ...x, [m.column]: Number(e.target.value) }))
                            }
                            className="h-7 max-w-[180px] rounded-md border border-line bg-white px-2 text-[12px]"
                            aria-label={`${COL_LABEL[m.column]} 매핑`}
                          >
                            <option value={-1}>— 없음 —</option>
                            {res.headers.map((h, i) => (
                              <option key={i} value={i}>
                                {h}
                              </option>
                            ))}
                          </select>
                        </Td>
                        <Td align="right" className={ask ? 'text-amber-700' : 'text-muted'}>
                          {m.index < 0 ? '—' : pct(m.confidence * 100, 0)}
                        </Td>
                      </tr>
                    );
                  })}
                </tbody>
              </Table>
            </section>

            <div className="space-y-6 xl:col-span-3">
              <section className="rounded-lg border border-line bg-white">
                <header className="px-6 pt-5 pb-3 text-[15px] font-semibold">서비스별</header>
                <Table>
                  <thead>
                    <tr>
                      <Th>서비스</Th>
                      <Th align="right">{res.hasTraceId ? '업무(trace)' : '업무(=호출)'}</Th>
                      <Th align="right">호출</Th>
                      <Th align="right">{res.hasTraceId ? '건당 원가' : '호출 1건 원가'}</Th>
                      <Th align="right">비용</Th>
                      <Th align="right">비중</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {res.byService.map((s) => (
                      <tr key={s.service}>
                        <Td className="font-medium">{s.service}</Td>
                        <Td align="right">{num(s.traces)}</Td>
                        <Td align="right">{num(s.calls)}</Td>
                        <Td align="right">
                          {s.unitKrw === null ? (
                            <span className="text-muted">요청 수 없음</span>
                          ) : (
                            exactWon(s.unitKrw)
                          )}
                        </Td>
                        <Td align="right">{won(s.krw)}</Td>
                        <Td align="right">{pct(s.share * 100)}</Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </section>
              <section className="rounded-lg border border-line bg-white">
                <header className="px-6 pt-5 pb-3 text-[15px] font-semibold">모델별</header>
                <Table>
                  <thead>
                    <tr>
                      <Th>모델</Th>
                      <Th align="right">호출</Th>
                      <Th align="right">비용</Th>
                      <Th align="right">비중</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {res.byModel.map((m) => (
                      <tr key={m.model}>
                        <Td className="font-medium">{m.label}</Td>
                        <Td align="right">{num(m.calls)}</Td>
                        <Td align="right">{won(m.krw)}</Td>
                        <Td align="right">{pct(m.share * 100)}</Td>
                      </tr>
                    ))}
                    {res.unpricedModels.map((m) => (
                      <tr key={m}>
                        <Td className="text-muted">
                          {m} <Badge tone="warn">단가 미등록</Badge>
                        </Td>
                        <Td align="right" className="text-muted">
                          —
                        </Td>
                        <Td align="right" className="text-muted">
                          금액 미포함
                        </Td>
                        <Td align="right">—</Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </section>
            </div>
          </div>
        </>
      )}

      <p className="rounded-md bg-canvas px-4 py-3 text-[12px] leading-relaxed text-muted">
        OpenAI 내보내기는 input_tokens에 캐시 읽기가 포함돼 있어 빼고 계산하고, Anthropic 내보내기는
        input_tokens가 이미 비캐시라 그대로 씁니다(어댑터를 잘못 고르면 금액이 달라지는 이유). 청구 CSV에는
        호출 1건의 다단계 정보가 없습니다.{' '}
        <b className="font-medium text-ink">trace_id 컬럼이 없으면 호출 1건 = 업무 1건</b>으로 계산합니다.
        업무 1건 원가는 SDK 연결 후 정확해집니다. 금액은 우리 단가표(정가) 기준 추정이며 약정·볼륨 할인은
        반영하지 않습니다.
      </p>
    </div>
  );
}
