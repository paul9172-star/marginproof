'use client';

import type { RoiView } from '@marginproof/db';
import { cx, pct, shortDate, won } from '@marginproof/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

/** 사내 AX 행동 기반 ROI — 수락 행동을 세고, 금액 환산은 고객 가정값으로만(추정 라벨) */
export function RoiCard({ slug, roi }: { slug: string; roi: RoiView }) {
  const router = useRouter();
  const [std, setStd] = useState(roi.stdMinutes?.toString() ?? '');
  const [hourly, setHourly] = useState(roi.hourlyKrw?.toString() ?? '');
  const [msg, setMsg] = useState<string | null>(null);

  async function save() {
    const r = await fetch(`/api/v1/services/${slug}/settings`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        std_minutes: std === '' ? null : Number(std),
        hourly_krw: hourly === '' ? null : Number(hourly),
      }),
    });
    setMsg(r.ok ? '가정값을 저장했습니다' : '저장 실패(숫자를 확인하세요)');
    if (r.ok) router.refresh();
  }

  const rows = roi.daily.map((d) => ({ ...d, label: shortDate(d.day) }));
  const multiple = roi.valueKrw !== null && roi.aiCostKrw > 0 ? roi.valueKrw / roi.aiCostKrw : null;
  return (
    <div className="space-y-5">
      <p className="rounded-md bg-canvas px-3 py-2 text-[13px] text-slate-700">
        <b className="font-semibold">고쳐서 쓴 것도 성과입니다.</b> 수락률은 그대로 쓴 것과 고쳐서 쓴 것을
        모두 셉니다. 버린 것만 실패로 봅니다.
      </p>
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Kpi
          label="수락률(그대로+고쳐서)"
          value={pct(roi.acceptancePct)}
          sub={`산출물 ${roi.total.toLocaleString('ko-KR')}건`}
        />
        <Kpi
          label="그대로 사용(good-as-is)"
          value={pct(roi.goodAsIsPct)}
          sub={`버림 ${pct(roi.rejectPct)}`}
        />
        <Kpi
          label="재작업 강도"
          value={roi.reworkIntensity === null ? '—' : `${(roi.reworkIntensity * 100).toFixed(0)}%`}
          sub="고친 산출물의 평균 수정 비율"
        />
        <Kpi
          label="수락 1건당 AI 원가"
          value={roi.costPerAcceptedKrw === null ? '—' : `₩${roi.costPerAcceptedKrw.toFixed(1)}`}
          sub={`이번 달 AI 원가 ${won(roi.aiCostKrw)}`}
        />
      </div>
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
        <div className="h-[200px]" role="img" aria-label="일별 수락 행동 누적 막대">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={rows} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid vertical={false} stroke="#e5e7eb" strokeDasharray="4 4" />
              <XAxis
                dataKey="label"
                tickLine={false}
                axisLine={{ stroke: '#cbd5e1' }}
                tick={{ fontSize: 11, fill: '#64748b' }}
              />
              <YAxis tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: '#64748b' }} width={44} />
              <Tooltip contentStyle={{ borderRadius: 8, border: '1px solid #e5e7eb', fontSize: 12 }} />
              <Bar dataKey="accept" name="그대로" stackId="a" fill="#2563eb" isAnimationActive={false} />
              <Bar dataKey="edit" name="고쳐서" stackId="a" fill="#93c5fd" isAnimationActive={false} />
              <Bar dataKey="reject" name="버림" stackId="a" fill="#fca5a5" isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        </div>
        <div className="rounded-lg border border-line p-4">
          <div className="text-[12px] font-medium text-muted">금액 환산(추정 — 보조 지표)</div>
          <div className="mt-2 flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1 text-[12px] text-muted">
              사람이 할 때 1건 표준 시간
              <span className="flex items-center gap-1">
                <input
                  value={std}
                  onChange={(e) => setStd(e.target.value)}
                  inputMode="decimal"
                  className="h-8 w-20 rounded-md border border-line px-2 text-right text-[13px] text-ink"
                />
                분
              </span>
            </label>
            <label className="flex flex-col gap-1 text-[12px] text-muted">
              시간당 인건비
              <span className="flex items-center gap-1">
                ₩
                <input
                  value={hourly}
                  onChange={(e) => setHourly(e.target.value)}
                  inputMode="numeric"
                  className="h-8 w-24 rounded-md border border-line px-2 text-right text-[13px] text-ink"
                />
              </span>
            </label>
            <button
              type="button"
              onClick={() => void save()}
              className="h-8 rounded-md bg-ink px-3 text-[12px] font-semibold text-white"
            >
              가정 저장
            </button>
          </div>
          {msg && (
            <div className={cx('mt-1 text-[12px]', msg.includes('실패') ? 'text-loss' : 'text-positive')}>
              {msg}
            </div>
          )}
          <dl className="mt-3 space-y-1.5 text-[13px]">
            <div className="flex justify-between">
              <dt className="text-muted">추정 절감 시간</dt>
              <dd className="tabular-nums">
                {roi.savedHours === null
                  ? '가정값 입력 필요'
                  : `${Math.round(roi.savedHours).toLocaleString('ko-KR')}시간`}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-muted">추정 가치</dt>
              <dd className="tabular-nums">{roi.valueKrw === null ? '—' : won(roi.valueKrw)}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-muted">AI 원가 대비</dt>
              <dd className="font-semibold tabular-nums">
                {multiple === null
                  ? '—'
                  : `×${multiple.toLocaleString('ko-KR', { maximumFractionDigits: 0 })}`}
              </dd>
            </div>
          </dl>
          <p className="mt-2 text-[11px] leading-relaxed text-muted">
            절감 시간 = (그대로 × 1 + 고쳐서 × (1 − 평균 수정 비율)) × 표준 시간. 결과는 가정값에 정비례하므로
            경영 보고에는 수락률·재작업 강도를 먼저 쓰세요.
          </p>
        </div>
      </div>
    </div>
  );
}

function Kpi({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="rounded-lg border border-line px-4 py-3">
      <div className="text-[12px] text-muted">{label}</div>
      <div className="mt-1 text-[22px] font-semibold tabular-nums">{value}</div>
      <div className="mt-0.5 text-[11px] text-muted">{sub}</div>
    </div>
  );
}
