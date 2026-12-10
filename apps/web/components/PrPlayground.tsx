'use client';

import { Badge, cx, pct, Table, Td, Th } from '@marginproof/ui';
import { useState } from 'react';

interface Result {
  ms: number;
  files: string[];
  detections: { kind: string; file: string; line: number | null; detail: string; confidence: number }[];
  prediction: {
    base: { unitKrw: number };
    head: { unitKrw: number };
    deltaPct: number | null;
    monthlyDeltaKrw: number;
    confidence: number;
  };
  gate: { result: 'pass' | 'warn' | 'block' | 'override'; wouldBlock: boolean; reasons: string[] };
  comment: string;
}

const GATE_TONE = { pass: 'positive', warn: 'warn', block: 'loss', override: 'neutral' } as const;
const GATE_LABEL = { pass: '통과', warn: '경고', block: '차단', override: '수동 통과' } as const;

/** diff를 붙여 넣어 봇이 남길 코멘트를 바로 본다(실측 프로파일 사용, 저장하지 않음) */
export function PrPlayground({
  services,
  samples,
}: {
  services: { slug: string; name: string }[];
  samples: { name: string; service: string; diff: string }[];
}) {
  const [diff, setDiff] = useState(samples[0]?.diff ?? '');
  const [service, setService] = useState(samples[0]?.service ?? 'chatbot');
  const [gateMode, setGateMode] = useState<'warn' | 'block'>('warn');
  const [res, setRes] = useState<Result | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<'comment' | 'raw'>('comment');

  async function run() {
    setBusy(true);
    setErr(null);
    try {
      const r = await fetch('/api/v1/pr/analyze', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ diff, service, config: `service: ${service}\ngate: ${gateMode}\n` }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(typeof j.error === 'string' ? j.error : '분석 실패');
      setRes(j);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[12px] text-muted">예시 diff</span>
          {samples.map((s) => (
            <button
              key={s.name}
              type="button"
              onClick={() => {
                setDiff(s.diff);
                setService(s.service);
                setRes(null);
              }}
              className="rounded-md border border-line px-2 py-1 text-[12px] text-slate-600 hover:bg-slate-50"
            >
              {s.name}
            </button>
          ))}
        </div>
        <textarea
          value={diff}
          onChange={(e) => setDiff(e.target.value)}
          spellCheck={false}
          aria-label="unified diff"
          placeholder="git diff origin/main...HEAD 결과를 붙여 넣으세요"
          className="h-[360px] w-full resize-y rounded-lg border border-line bg-canvas p-3 font-mono text-[11px] leading-relaxed text-ink outline-none focus:border-slate-400"
        />
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5 text-[12px] text-muted">
            서비스
            <select
              value={service}
              onChange={(e) => setService(e.target.value)}
              className="h-8 rounded-md border border-line bg-white px-2 text-[12px] text-ink"
            >
              {services.map((s) => (
                <option key={s.slug} value={s.slug}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1.5 text-[12px] text-muted">
            게이트
            <select
              value={gateMode}
              onChange={(e) => setGateMode(e.target.value as 'warn' | 'block')}
              className="h-8 rounded-md border border-line bg-white px-2 text-[12px] text-ink"
            >
              <option value="warn">warn-only(기본)</option>
              <option value="block">block</option>
            </select>
          </label>
          <button
            type="button"
            onClick={() => void run()}
            disabled={busy || !diff.trim()}
            className="ml-auto inline-flex h-9 items-center rounded-lg bg-ink px-4 text-[13px] font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {busy ? '분석 중…' : '원가 영향 분석'}
          </button>
        </div>
        {err && <p className="text-[13px] text-loss">{err}</p>}
      </div>

      <div className="min-w-0">
        {!res ? (
          <div className="flex h-full min-h-[300px] items-center justify-center rounded-lg border border-dashed border-line text-[13px] text-muted">
            왼쪽 diff를 분석하면 봇이 PR에 남길 코멘트가 여기에 나옵니다
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2 text-[13px]">
              <Badge tone={GATE_TONE[res.gate.result]}>{GATE_LABEL[res.gate.result]}</Badge>
              {res.gate.wouldBlock && res.gate.result === 'warn' && (
                <Badge tone="muted">차단 조건 충족 — 경고로 낮춤</Badge>
              )}
              <span
                className={cx(
                  'font-semibold tabular-nums',
                  (res.prediction.deltaPct ?? 0) > 0 ? 'text-loss' : 'text-positive',
                )}
              >
                건당{' '}
                {res.prediction.deltaPct === null
                  ? '—'
                  : `${res.prediction.deltaPct > 0 ? '+' : ''}${res.prediction.deltaPct.toFixed(1)}%`}
              </span>
              <span className="text-muted">
                월 {res.prediction.monthlyDeltaKrw >= 0 ? '+' : '-'}₩
                {Math.abs(res.prediction.monthlyDeltaKrw).toLocaleString('ko-KR')} · 신뢰도{' '}
                {pct(res.prediction.confidence * 100, 0)} · {res.ms}ms
              </span>
              <div className="ml-auto flex rounded-md border border-line p-0.5 text-[12px]">
                {(['comment', 'raw'] as const).map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => setView(v)}
                    className={cx(
                      'rounded px-2 py-0.5',
                      view === v ? 'bg-slate-100 font-semibold' : 'text-muted',
                    )}
                  >
                    {v === 'comment' ? '감지 규칙' : '코멘트 원문'}
                  </button>
                ))}
              </div>
            </div>
            {view === 'raw' ? (
              <pre className="max-h-[420px] overflow-auto rounded-lg border border-line bg-canvas p-4 font-mono text-[11px] leading-relaxed whitespace-pre-wrap">
                {res.comment}
              </pre>
            ) : res.detections.length === 0 ? (
              <p className="rounded-lg border border-line px-4 py-6 text-center text-[13px] text-muted">
                감지된 원가 변화가 없습니다(테스트·문서·스타일 파일은 제외).
              </p>
            ) : (
              <div className="rounded-lg border border-line">
                <Table>
                  <thead>
                    <tr>
                      <Th>규칙</Th>
                      <Th>위치</Th>
                      <Th>내용</Th>
                      <Th align="right">신뢰도</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {res.detections.map((d, i) => (
                      <tr key={i}>
                        <Td mono>{d.kind}</Td>
                        <Td mono className="text-muted">
                          {d.file}
                          {d.line ? `:${d.line}` : ''}
                        </Td>
                        <Td className="whitespace-normal">{d.detail}</Td>
                        <Td align="right">{pct(d.confidence * 100, 0)}</Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </div>
            )}
            {res.gate.reasons.length > 0 && (
              <p className="text-[12px] text-muted">게이트 사유: {res.gate.reasons.join(' · ')}</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
