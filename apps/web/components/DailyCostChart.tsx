'use client';

import { shortDate, won, wonShort } from '@marginproof/ui';
import { useState } from 'react';
import {
  Area,
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

export interface DailyPoint {
  day: string;
  actualKrw: number | null;
  forecastKrw: number | null;
  bandLowKrw: number | null;
  bandHighKrw: number | null;
}

/** 일별 AI 원가 막대 + 월말 예측 점선 + p10~p90 음영 */
export function DailyCostChart({ data, elapsedDays }: { data: DailyPoint[]; elapsedDays: number }) {
  const [asTable, setAsTable] = useState(false);
  const rows = data.map((d) => ({
    ...d,
    label: shortDate(d.day),
    band: d.bandLowKrw === null || d.bandHighKrw === null ? null : [d.bandLowKrw, d.bandHighKrw],
    // 실제 마지막 날에서 점선이 시작되게 연결점 추가
    line: d.forecastKrw ?? (data.indexOf(d) === elapsedDays - 1 ? d.actualKrw : null),
  }));
  const boundary = rows[elapsedDays - 1]?.label;
  return (
    <div>
      <div className="mb-3 flex items-center justify-between">
        <div className="flex items-center gap-5 text-[12px] text-slate-600">
          <span className="inline-flex items-center gap-2">
            <span className="h-[3px] w-5 rounded bg-accent" />
            실제 비용
          </span>
          <span className="inline-flex items-center gap-2">
            <span className="w-5 border-t-2 border-dotted border-accent" />
            예측 비용(선형)
          </span>
          <span className="inline-flex items-center gap-2">
            <span className="h-2.5 w-5 rounded-sm bg-blue-100" />
            예측 구간 p10~p90
          </span>
        </div>
        <button
          type="button"
          onClick={() => setAsTable((v) => !v)}
          className="rounded-md border border-line px-2.5 py-1 text-[12px] text-slate-600 hover:bg-slate-50"
        >
          {asTable ? '차트로 보기' : '표로 보기'}
        </button>
      </div>
      {asTable ? (
        <div className="max-h-[260px] overflow-y-auto rounded-md border border-line">
          <table className="w-full text-[12px]">
            <thead className="sticky top-0 bg-canvas text-muted">
              <tr>
                <th scope="col" className="px-3 py-2 text-left font-medium">
                  날짜
                </th>
                <th scope="col" className="px-3 py-2 text-right font-medium">
                  실제
                </th>
                <th scope="col" className="px-3 py-2 text-right font-medium">
                  예측
                </th>
                <th scope="col" className="px-3 py-2 text-right font-medium">
                  구간
                </th>
              </tr>
            </thead>
            <tbody>
              {data.map((d) => (
                <tr key={d.day} className="border-t border-line">
                  <td className="px-3 py-1.5">{d.day}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">
                    {d.actualKrw === null ? '—' : won(d.actualKrw)}
                  </td>
                  <td className="px-3 py-1.5 text-right tabular-nums">
                    {d.forecastKrw === null ? '—' : won(d.forecastKrw)}
                  </td>
                  <td className="px-3 py-1.5 text-right tabular-nums text-muted">
                    {d.bandLowKrw === null ? '—' : `${won(d.bandLowKrw)} ~ ${won(d.bandHighKrw)}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div
          className="h-[260px] w-full"
          role="img"
          aria-label="일별 AI 원가 추이와 월말 예측 차트. 표로 보기 버튼으로 숫자를 확인할 수 있습니다."
        >
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={rows} margin={{ top: 8, right: 8, left: 8, bottom: 0 }} barCategoryGap="38%">
              <CartesianGrid vertical={false} stroke="#e5e7eb" strokeDasharray="4 4" />
              <XAxis
                dataKey="label"
                tickLine={false}
                axisLine={{ stroke: '#cbd5e1' }}
                tick={{ fontSize: 11, fill: '#64748b' }}
                // 좁은 화면에서는 라벨을 건너뛰어 겹치지 않게(첫날·마지막 날은 항상 표시)
                interval="preserveStartEnd"
                minTickGap={6}
              />
              <YAxis
                tickLine={false}
                axisLine={false}
                tick={{ fontSize: 11, fill: '#64748b' }}
                tickFormatter={(v: number) => wonShort(v)}
                width={64}
              />
              <Tooltip
                cursor={{ fill: '#f1f5f9' }}
                contentStyle={{ borderRadius: 8, border: '1px solid #e5e7eb', fontSize: 12 }}
                formatter={(v, name) => {
                  if (Array.isArray(v))
                    return [`${won(v[0] as number)} ~ ${won(v[1] as number)}`, '예측 구간'];
                  return [won(v as number), name === 'actualKrw' ? '실제' : '예측'];
                }}
                labelFormatter={(l) => `12월 ${String(l).slice(3)}일`}
              />
              <Area
                dataKey="band"
                stroke="none"
                fill="#dbeafe"
                fillOpacity={0.7}
                isAnimationActive={false}
                connectNulls={false}
              />
              <Bar
                dataKey="actualKrw"
                fill="#2563eb"
                radius={[2, 2, 0, 0]}
                maxBarSize={14}
                isAnimationActive={false}
              />
              <Line
                dataKey="line"
                stroke="#2563eb"
                strokeWidth={1.75}
                strokeDasharray="2 4"
                dot={false}
                isAnimationActive={false}
                connectNulls
              />
              {boundary && <ReferenceLine x={boundary} stroke="#94a3b8" strokeDasharray="4 4" />}
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}
