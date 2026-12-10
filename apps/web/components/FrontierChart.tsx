'use client';

import type { FrontierView } from '@marginproof/db';
import { Badge, cx, Table, Td, Th, unitWon } from '@marginproof/ui';
import {
  CartesianGrid,
  ComposedChart,
  LabelList,
  Line,
  ResponsiveContainer,
  Scatter,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from 'recharts';

/** 비용-품질 프론티어 — X 품질, Y 건당 원가(로그). 프론티어 선 위(지배된 점)는 교체 후보 */
export function FrontierChart({ data }: { data: FrontierView }) {
  const pts = data.points.map((p) => ({ ...p, x: p.quality, y: p.unitKrw }));
  const frontier = pts.filter((p) => p.onFrontier).sort((a, b) => a.x - b.x);
  const baseline = pts.find((p) => p.isBaseline);
  const cheaperSimilar = pts
    .filter((p) => !p.isBaseline && p.onFrontier && baseline && p.y < baseline.y)
    .sort((a, b) => b.x - a.x)[0];
  const minQ = Math.floor(Math.min(...pts.map((p) => p.x)) - 1);
  const maxQ = Math.ceil(Math.max(...pts.map((p) => p.x)) + 1);
  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
      <div>
        <div className="h-[320px]" role="img" aria-label="후보 모델의 품질과 건당 원가 산점도와 프론티어 선">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart margin={{ top: 30, right: 28, left: 8, bottom: 8 }}>
              <CartesianGrid stroke="#e5e7eb" strokeDasharray="4 4" />
              <XAxis
                type="number"
                dataKey="x"
                domain={[minQ, maxQ]}
                tickLine={false}
                axisLine={{ stroke: '#cbd5e1' }}
                tick={{ fontSize: 11, fill: '#64748b' }}
                label={{
                  value: 'Shadow Eval 품질(점) →',
                  position: 'insideBottomRight',
                  offset: -4,
                  fontSize: 11,
                  fill: '#64748b',
                }}
              />
              <YAxis
                type="number"
                dataKey="y"
                scale="log"
                domain={['auto', 'auto']}
                tickLine={false}
                axisLine={false}
                tick={{ fontSize: 11, fill: '#64748b' }}
                tickFormatter={(v: number) => unitWon(v)}
                width={64}
              />
              <ZAxis range={[90, 90]} />
              <Tooltip
                cursor={{ strokeDasharray: '3 3' }}
                contentStyle={{ borderRadius: 8, border: '1px solid #e5e7eb', fontSize: 12 }}
                formatter={(v, name) =>
                  name === 'y' ? [unitWon(v as number), '건당 원가'] : [`${v}점`, '품질']
                }
                labelFormatter={() => ''}
              />
              <Line
                data={frontier}
                dataKey="y"
                type="linear"
                stroke="#2563eb"
                strokeWidth={1.5}
                strokeDasharray="5 4"
                dot={false}
                isAnimationActive={false}
                legendType="none"
              />
              <Scatter data={pts.filter((p) => !p.onFrontier)} fill="#dc2626" isAnimationActive={false}>
                <LabelList dataKey="label" position="top" style={{ fontSize: 10, fill: '#b91c1c' }} />
              </Scatter>
              <Scatter
                data={pts.filter((p) => p.onFrontier && !p.isBaseline)}
                fill="#2563eb"
                isAnimationActive={false}
              >
                <LabelList dataKey="label" position="top" style={{ fontSize: 10, fill: '#334155' }} />
              </Scatter>
              <Scatter
                data={pts.filter((p) => p.isBaseline)}
                fill="#0f172a"
                shape="diamond"
                isAnimationActive={false}
              >
                <LabelList
                  dataKey="label"
                  position="bottom"
                  style={{ fontSize: 10, fill: '#0f172a', fontWeight: 600 }}
                />
              </Scatter>
            </ComposedChart>
          </ResponsiveContainer>
        </div>
        <div className="mt-2 flex flex-wrap gap-4 text-[12px] text-slate-600">
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rotate-45 bg-ink" /> 현재 모델
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-full bg-accent" /> 프론티어(같은 품질에서 가장 쌈)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-full bg-loss" /> 지배됨 — 더 싸고 품질이 같거나 높은 후보가 있음
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-5 border-t-2 border-dashed border-accent" /> 프론티어 선(Y축 로그)
          </span>
        </div>
      </div>
      <div className="min-w-0">
        {cheaperSimilar && baseline && (
          <p className="mb-3 rounded-md bg-blue-50 px-3 py-2 text-[13px] text-blue-900">
            현재 <b>{baseline.label}</b>({baseline.x}점, {unitWon(baseline.y)}) 대비{' '}
            <b>{cheaperSimilar.label}</b>는 품질 {(cheaperSimilar.x - baseline.x).toFixed(1)}점, 건당 원가{' '}
            {(((cheaperSimilar.y - baseline.y) / baseline.y) * 100).toFixed(0)}% — 승격 조건(품질 −3점
            이내·절감 30% 이상)
            {baseline.x - cheaperSimilar.x <= 3 && (baseline.y - cheaperSimilar.y) / baseline.y >= 0.3
              ? '을 충족합니다.'
              : '은 충족하지 않습니다.'}
          </p>
        )}
        <div className="rounded-lg border border-line">
          <Table>
            <thead>
              <tr>
                <Th>모델</Th>
                <Th align="right">품질</Th>
                <Th align="right">건당 원가</Th>
                <Th>판정</Th>
              </tr>
            </thead>
            <tbody>
              {[...pts]
                .sort((a, b) => b.x - a.x)
                .map((p) => (
                  <tr key={p.model} className={cx(p.isBaseline && 'bg-canvas/70')}>
                    <Td className="font-medium">
                      {p.label}
                      {p.isBaseline && <span className="ml-1.5 text-[11px] text-muted">현재</span>}
                    </Td>
                    <Td align="right">{p.x.toFixed(1)}</Td>
                    <Td align="right">{unitWon(p.y)}</Td>
                    <Td>
                      {p.onFrontier ? (
                        <Badge tone="info">프론티어</Badge>
                      ) : (
                        <Badge
                          tone="loss"
                          title={`${data.points.find((q) => q.model === p.dominatedBy)?.label}가 더 싸고 품질이 같거나 높음`}
                        >
                          교체 후보
                        </Badge>
                      )}
                      {!p.isBaseline && p.confidence === 'low' && (
                        <span className="ml-1.5 text-[11px] text-muted">신뢰 낮음</span>
                      )}
                    </Td>
                  </tr>
                ))}
            </tbody>
          </Table>
        </div>
        <p className="mt-2 text-[12px] text-muted">
          품질 = 같은 골든셋(서비스별 150~300건)에서 LLM-as-judge + 사람 표본 30건 교차 점수. 데모 점수는 시드
          값이며, 실제 평가 워커는 고객 환경에서 실행해 점수만 회수합니다(원문 미저장). 건당 원가 = 실측
          토큰을 후보 단가로 다시 계산(토큰 동일 가정 ±15%).
        </p>
      </div>
    </div>
  );
}
