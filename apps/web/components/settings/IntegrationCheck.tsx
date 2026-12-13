'use client';

import type { HealthTone, IntegrationHealth } from '@marginproof/db';
import { Badge, exactWon, num, Table, Td, Th } from '@marginproof/ui';
import Link from 'next/link';
import { useState } from 'react';
import { btn2Cls, call, Msg } from './api';

const toneCls: Record<HealthTone, string> = {
  ok: 'border-emerald-200 bg-emerald-50/60',
  info: 'border-line bg-slate-50',
  warn: 'border-amber-200 bg-amber-50/60',
};
const toneLabel: Record<HealthTone, string> = { ok: '정상', info: '참고', warn: '확인 필요' };

/** 연동 확인 — 데이터가 들어오는지, 업무 1건에 호출이 몇 번 묶였는지 */
export function IntegrationCheck({ initial, usdKrw }: { initial: IntegrationHealth; usdKrw: number }) {
  const [h, setH] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);

  const refresh = async () => {
    setBusy(true);
    const r = await call<{ health: IntegrationHealth }>('/api/v1/workspace/health', 'GET');
    setBusy(false);
    if (!r.ok) return setErr(r.error);
    setErr(null);
    setH(r.data.health);
    setCheckedAt(
      new Date().toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
    );
  };

  const withData = h.services.filter((s) => s.calls > 0);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-[13px]">
        <Stat label="마지막 실시간 호출" value={h.lastLiveAt ?? '없음'} />
        <Stat label="오늘(실시간)" value={`${num(h.liveToday)}건`} />
        <Stat label="최근 7일(실시간)" value={`${num(h.live7d)}건`} />
        <Stat label="CSV 저장" value={h.csvImports ? `${h.csvImports}개 · 마지막 ${h.lastCsvAt}` : '없음'} />
        <div className="ml-auto flex items-center gap-2">
          {checkedAt && <span className="text-[12px] text-muted">{checkedAt} 확인</span>}
          <button type="button" className={btn2Cls} onClick={refresh} disabled={busy}>
            {busy ? '확인 중…' : '다시 확인'}
          </button>
        </div>
      </div>
      <Msg ok={false} text={err} />

      <ul className="space-y-2" aria-label="점검 결과">
        {h.checks.map((c) => (
          <li key={c.title} className={`rounded-md border px-4 py-3 ${toneCls[c.tone]}`}>
            <div className="flex items-center gap-2 text-[13px] font-semibold text-ink">
              <Badge tone={c.tone === 'ok' ? 'positive' : c.tone === 'warn' ? 'warn' : 'neutral'}>
                {toneLabel[c.tone]}
              </Badge>
              {c.title}
            </div>
            <p className="mt-1 text-[12px] leading-relaxed text-slate-700">{c.body}</p>
          </li>
        ))}
      </ul>

      {withData.length > 0 && (
        <section>
          <h3 className="mb-2 text-[13px] font-semibold">
            서비스별 — 업무 1건에 호출이 몇 번 묶였나{' '}
            <span className="font-normal text-muted">(최근 30일)</span>
          </h3>
          <Table>
            <thead>
              <tr>
                <Th>서비스</Th>
                <Th align="right">호출</Th>
                <Th align="right">업무</Th>
                <Th align="right">호출/업무</Th>
                <Th>들어온 경로</Th>
                <Th align="right">유저 ID 없음</Th>
              </tr>
            </thead>
            <tbody>
              {withData.map((s) => (
                <tr key={s.slug}>
                  <Td className="font-medium">{s.name}</Td>
                  <Td align="right">{num(s.calls)}</Td>
                  <Td align="right">{num(s.traces)}</Td>
                  <Td align="right">
                    <span
                      title={
                        s.ratioBasis === 'live' && s.csvCalls
                          ? '실시간으로 들어온 호출만 계산(CSV 제외)'
                          : undefined
                      }
                    >
                      {s.callsPerTrace === null ? '—' : s.callsPerTrace.toFixed(2)}
                    </span>
                    {s.perCallTraces > 0 && (
                      <Badge
                        tone="warn"
                        className="ml-2"
                        title="CSV에 trace_id가 없어 호출 1건을 업무 1건으로 셌습니다"
                      >
                        호출 기준
                      </Badge>
                    )}
                  </Td>
                  <Td className="text-slate-600">
                    {[
                      s.liveCalls ? `실시간 ${num(s.liveCalls)}` : '',
                      s.csvCalls ? `CSV ${num(s.csvCalls)}` : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </Td>
                  <Td
                    align="right"
                    className={s.traces >= 10 && s.untaggedTraces / s.traces > 0.2 ? 'text-loss' : ''}
                  >
                    {s.traces ? `${Math.round((s.untaggedTraces / s.traces) * 100)}%` : '—'}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
          <p className="mt-2 text-[12px] leading-relaxed text-muted">
            호출/업무가 2.00이면 업무 1건마다 AI를 평균 2번 불렀다는 뜻입니다(실시간으로 들어온 호출 기준 —
            trace_id 없는 CSV는 1.00으로 고정이라 뺍니다). 여러 번 부르는 기능인데 1.00으로 나오면 traceId가
            호출마다 따로 만들어지고 있는 것입니다 —{' '}
            <Link href="/guide#3-4-여러-번-호출-업무-1건-가장-중요" className="text-accent hover:underline">
              가이드 3-4
            </Link>
            .
          </p>
        </section>
      )}

      {h.recent.length > 0 && (
        <section>
          <h3 className="mb-2 text-[13px] font-semibold">최근 들어온 호출 {h.recent.length}건</h3>
          <Table>
            <thead>
              <tr>
                <Th>시각(호출)</Th>
                <Th>서비스</Th>
                <Th>경로</Th>
                <Th>업무 ID</Th>
                <Th>단계</Th>
                <Th>모델</Th>
                <Th align="right">토큰(입력/출력)</Th>
                <Th align="right">원가</Th>
                <Th>유저</Th>
              </tr>
            </thead>
            <tbody>
              {h.recent.map((e) => (
                <tr key={e.id}>
                  <Td className="whitespace-nowrap text-slate-600">{e.at}</Td>
                  <Td>{e.service}</Td>
                  <Td>{e.source === 'live' ? '실시간' : 'CSV'}</Td>
                  <Td className="font-mono text-[12px]">
                    {e.traceShort ?? (
                      <span className="font-sans text-muted" title="trace_id 없음 — 호출 1건 = 업무 1건">
                        없음
                      </span>
                    )}
                  </Td>
                  <Td className="text-slate-600">{e.span ?? '—'}</Td>
                  <Td className="text-slate-600">
                    {e.model}
                    {e.status !== 'ok' && <span className="ml-1 text-loss">({e.status})</span>}
                  </Td>
                  <Td align="right">
                    {num(e.inputTokens)} / {num(e.outputTokens)}
                  </Td>
                  <Td align="right">
                    {e.priced ? (
                      exactWon((e.costMicros * usdKrw) / 1e6)
                    ) : (
                      <span className="text-amber-700">단가 없음</span>
                    )}
                  </Td>
                  <Td>{e.hasUser ? '있음' : <span className="text-muted">없음</span>}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
          <p className="mt-2 text-[12px] text-muted">
            프롬프트·응답 본문은 받지 않습니다. 같은 업무 ID가 여러 줄이면 그 호출들이 업무 1건으로 묶인
            것입니다.
          </p>
        </section>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-[11px] text-muted">{label}</div>
      <div className="font-medium tabular-nums text-ink">{value}</div>
    </div>
  );
}
