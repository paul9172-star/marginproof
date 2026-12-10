'use client';

import { shortDate, unitWon, won } from '@marginproof/ui';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

const axis = { fontSize: 11, fill: '#64748b' };

/** 건당 원가 일별 추세 */
export function UnitTrendChart({
  data,
}: {
  data: { day: string; unitKrw: number | null; traces: number }[];
}) {
  const rows = data.map((d) => ({ ...d, label: shortDate(d.day) }));
  const vals = rows.map((r) => r.unitKrw ?? 0).filter((v) => v > 0);
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const pad = Math.max((max - min) * 0.6, max * 0.02);
  return (
    <div className="h-[180px]" role="img" aria-label="일별 건당 원가 추세">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={rows} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          <CartesianGrid vertical={false} stroke="#e5e7eb" strokeDasharray="4 4" />
          <XAxis dataKey="label" tickLine={false} axisLine={{ stroke: '#cbd5e1' }} tick={axis} />
          <YAxis
            tickLine={false}
            axisLine={false}
            tick={axis}
            width={56}
            domain={[Math.max(0, min - pad), max + pad]}
            tickFormatter={(v: number) => `₩${v.toFixed(v < 100 ? 1 : 0)}`}
          />
          <Tooltip
            contentStyle={{ borderRadius: 8, border: '1px solid #e5e7eb', fontSize: 12 }}
            formatter={(v) => [`₩${(v as number).toFixed(2)}`, '건당 원가']}
          />
          <Line
            dataKey="unitKrw"
            stroke="#2563eb"
            strokeWidth={2}
            dot={{ r: 2.5, fill: '#2563eb' }}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

/** 히스토그램 — 손실 구간(to ≤ 0)만 빨강 */
export function HistogramChart({
  data,
  format = 'won',
  lossBelowZero = false,
  label,
}: {
  data: { from: number; to: number; count: number }[];
  format?: 'won' | 'pct';
  lossBelowZero?: boolean;
  label: string;
}) {
  const rows = data.map((b) => ({
    ...b,
    name: format === 'pct' ? `${b.from}~${b.to}%` : `${unitWon(b.from)}~`,
  }));
  return (
    <div className="h-[200px]" role="img" aria-label={label}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={rows} margin={{ top: 8, right: 8, left: 0, bottom: 0 }} barCategoryGap="12%">
          <CartesianGrid vertical={false} stroke="#e5e7eb" strokeDasharray="4 4" />
          <XAxis
            dataKey="name"
            tickLine={false}
            axisLine={{ stroke: '#cbd5e1' }}
            tick={{ ...axis, fontSize: 10 }}
            interval={0}
          />
          <YAxis tickLine={false} axisLine={false} tick={axis} width={40} allowDecimals={false} />
          <Tooltip
            cursor={{ fill: '#f1f5f9' }}
            contentStyle={{ borderRadius: 8, border: '1px solid #e5e7eb', fontSize: 12 }}
            formatter={(v) => [`${v}`, format === 'pct' ? '유저 수' : '업무 수']}
          />
          <Bar dataKey="count" radius={[2, 2, 0, 0]} isAnimationActive={false}>
            {rows.map((r, i) => (
              <Cell key={i} fill={lossBelowZero && r.to <= 0 ? '#dc2626' : '#2563eb'} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export function WonValue({ v }: { v: number }) {
  return <>{won(v)}</>;
}
