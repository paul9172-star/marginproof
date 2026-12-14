import type { UserState } from '@marginproof/core';
import { getCtx, getUserMargins } from '@marginproof/db';
import { Card, cx, InfoDot, num, pct, Stat, Table, Td, Th, won, wonSigned } from '@marginproof/ui';
import Link from 'next/link';
import { HistogramChart } from '@/components/MiniCharts';
import { StateBadge } from '@/components/StateBadge';
import { Toolbar } from '@/components/Toolbar';
import { db, serviceOptions } from '@/lib/data';

export const dynamic = 'force-dynamic';

const STATES: { key: UserState | 'all'; label: string }[] = [
  { key: 'all', label: '전체' },
  { key: 'deficit', label: '적자' },
  { key: 'watch', label: '주의(마진율 <20%)' },
  { key: 'pending', label: '판정 보류' },
  { key: 'normal', label: '정상' },
];

export default async function UsersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const sp = await searchParams;
  const service = sp.service ?? '';
  const state = (sp.state ?? 'all') as UserState | 'all';
  const limit = Math.min(Number(sp.limit ?? 50) || 50, 5000);
  const d = await db();
  const ctx = await getCtx(d);
  // 대고객 서비스만(사내 도구는 구독 매출이 없어 마진을 따지지 않는다)
  const SERVICES = [
    { key: '', label: '대고객 전체' },
    ...(await serviceOptions(d))
      .filter((o) => o.kind === 'customer')
      .sort((a, b) => b.traces - a.traces)
      .map((o) => ({ key: o.slug, label: o.name })),
  ];
  const all = await getUserMargins(d, { service: service || undefined }, ctx);
  const filtered = await getUserMargins(d, { service: service || undefined, state }, ctx);
  const s = all.summary;
  const q = (patch: Record<string, string>) => {
    const p = new URLSearchParams({
      ...(service ? { service } : {}),
      ...(state !== 'all' ? { state } : {}),
      ...patch,
    });
    for (const [k, v] of [...p.entries()]) if (!v) p.delete(k);
    const str = p.toString();
    return `/users${str ? `?${str}` : ''}`;
  };

  return (
    <>
      <Toolbar section="적자 유저 관리" page="유저별 AI 원가 차감 마진" from={ctx.from} to={ctx.to} />
      <div className="space-y-6 px-4 py-5 sm:px-8 sm:py-6">
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
          <div className="rounded-lg border border-line bg-white px-5 py-4">
            <Stat
              label="적자 유저"
              value={<span className="text-loss">{num(s.deficit)}명</span>}
              sub={`3일 연속 적자 · 표본 충족`}
            />
          </div>
          <div className="rounded-lg border border-line bg-white px-5 py-4">
            <Stat
              label="적자 총액(월말 예상)"
              value={<span className="text-loss">{won(s.deficitLossKrw)}</span>}
              sub="적자 유저 마진 합"
            />
          </div>
          <div className="rounded-lg border border-line bg-white px-5 py-4">
            <Stat label="흑자 전환 후보" value={`${num(s.recoverable)}명`} sub="경량 모델 강등 시 마진 ≥ 0" />
          </div>
          <div className="rounded-lg border border-line bg-white px-5 py-4">
            <Stat
              label="판정 보류"
              value={`${num(s.pending)}명`}
              sub={`신규 ${num(s.pendingNew)} · 표본 부족 ${num(s.pendingSample)} · 그중 마진 음수 ${num(s.pendingNegative)}`}
            />
          </div>
          <div className="rounded-lg border border-line bg-white px-5 py-4">
            <Stat
              label="무료 유저 원가(월말 예상)"
              value={won(s.freeUsersProjectedKrw)}
              sub={`${num(s.freeUsers)}명 · 매출 0 — 마진 표에서 제외`}
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
          <Card
            title={
              <span className="inline-flex items-center gap-2">
                유저별 AI 원가 차감 마진율 분포{' '}
                <InfoDot text="평균만 보면 안 보이는 꼬리. 0% 미만 구간(빨강)이 구독료보다 AI 원가를 더 쓰는 유저입니다." />
              </span>
            }
            className="xl:col-span-2"
          >
            <HistogramChart
              data={all.histogram}
              format="pct"
              lossBelowZero
              label="유저별 AI 원가 차감 마진율 분포"
            />
          </Card>
          <Card title="판정 규칙">
            <ul className="space-y-2 text-[13px] leading-relaxed text-muted">
              <li>
                <b className="font-medium text-ink">AI 원가 차감 마진</b> = 월 구독료 − 월말 예상 AI 원가(누적
                × {ctx.monthDays} ÷ {ctx.elapsedDays}). 인프라·인건비 제외
              </li>
              <li>
                <b className="font-medium text-ink">적자</b>: 마진 &lt; 0 이{' '}
                <b className="font-medium text-ink">3일 연속</b>
              </li>
              <li>
                <b className="font-medium text-ink">판정 보류</b>: 30일 환산 20콜·₩1,000 미만, 또는 가입 7일
                미만
              </li>
              <li>
                화이트리스트·월말 자동 복구·
                <b className="font-medium text-ink">자동 강등 기본 OFF(관찰 모드)</b>
              </li>
              <li>이 화면에는 삭제·차단이 없습니다. 계정 조치가 아니라 라우팅 조치만 만듭니다.</li>
            </ul>
          </Card>
        </div>

        <Card padded={false}>
          <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4">
            <div className="flex flex-wrap gap-1.5">
              {SERVICES.map((x) => (
                <Link
                  key={x.key}
                  href={q({ service: x.key, limit: '' })}
                  className={cx(
                    'rounded-md border px-2.5 py-1 text-[12px]',
                    service === x.key
                      ? 'border-ink bg-ink text-white'
                      : 'border-line text-slate-600 hover:bg-slate-50',
                  )}
                >
                  {x.label}
                </Link>
              ))}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {STATES.map((x) => (
                <Link
                  key={x.key}
                  href={q({ state: x.key === 'all' ? '' : x.key, limit: '' })}
                  className={cx(
                    'rounded-md px-2.5 py-1 text-[12px]',
                    state === x.key
                      ? 'bg-slate-200 font-semibold text-ink'
                      : 'text-slate-600 hover:bg-slate-100',
                  )}
                >
                  {x.label}
                </Link>
              ))}
            </div>
          </div>
          <Table>
            <thead>
              <tr>
                <Th>유저 / 플랜</Th>
                <Th>서비스</Th>
                <Th align="right">월 구독료</Th>
                <Th align="right">이번 달 누적 원가</Th>
                <Th align="right">월말 예상 원가</Th>
                <Th align="right">AI 원가 차감 마진</Th>
                <Th align="right">사용량(누적 → 월 환산)</Th>
                <Th align="center">적자 연속일</Th>
                <Th>상태</Th>
                <Th align="right">강등 시 마진</Th>
              </tr>
            </thead>
            <tbody>
              {all.summary.users === 0 && (
                <tr>
                  <td colSpan={10} className="px-6 py-8 text-center text-[13px] text-muted">
                    유료 구독이 없어 유저별 마진을 계산할 수 없습니다.{' '}
                    {ctx.mode === 'workspace' ? (
                      <>
                        <Link
                          href="/settings#subscriptions"
                          className="font-medium text-accent hover:underline"
                        >
                          설정 → 구독 매출
                        </Link>
                        에서 구독 목록 CSV를 올리세요. SDK의 userId와 같은 유저가 이어지려면 같은 userSalt를
                        쓰면 됩니다.
                      </>
                    ) : (
                      '이 서비스에는 유료 구독이 없습니다.'
                    )}
                  </td>
                </tr>
              )}
              {filtered.rows.slice(0, limit).map((r) => (
                <tr key={`${r.service}-${r.userRef}`} className="hover:bg-slate-50">
                  <Td>
                    <span className="font-medium">user_{r.shortId}</span>
                    <span className="text-muted"> · {r.plan}</span>
                    <div
                      className="font-mono text-[10px] text-slate-500"
                      title="고객사 salt HMAC — 원문 ID는 저장하지 않음"
                    >
                      {r.userRef.slice(0, 12)}…
                    </div>
                  </Td>
                  <Td className="text-slate-600">{r.serviceName}</Td>
                  <Td align="right">{won(r.revenueKrw)}</Td>
                  <Td align="right" className="text-slate-600">
                    {won(r.mtdCostKrw)}
                  </Td>
                  <Td align="right">{won(r.projectedCostKrw)}</Td>
                  <Td align="right" className={r.marginKrw < 0 ? 'font-medium text-loss' : 'text-positive'}>
                    {wonSigned(r.marginKrw)}
                    <div className="text-[11px]">{pct(r.marginPct)}</div>
                  </Td>
                  <Td align="right" className="text-slate-600">
                    {num(r.mtdTraces)}건 → {num(r.projectedTraces)}건
                  </Td>
                  <Td align="center" className={r.negStreak >= 3 ? 'text-loss' : 'text-muted'}>
                    {r.negStreak}일
                  </Td>
                  <Td>
                    <StateBadge state={r.state} reason={r.pendingReason} />
                  </Td>
                  <Td
                    align="right"
                    className={
                      r.downgradeMarginKrw !== null && r.downgradeMarginKrw < 0
                        ? 'text-loss'
                        : 'text-slate-600'
                    }
                  >
                    {wonSigned(r.downgradeMarginKrw)}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
          <div className="flex items-center justify-between px-6 py-3 text-[12px] text-muted">
            <span>
              {num(Math.min(limit, filtered.rows.length))} / {num(filtered.rows.length)}명 표시 · 마진 낮은 순
              · 이름·이메일은 저장하지 않습니다(고객사 DB에서 매핑)
            </span>
            {filtered.rows.length > limit && (
              <Link
                href={q({ limit: String(limit + 200) })}
                className="rounded-md border border-line px-2.5 py-1 text-slate-600 hover:bg-slate-50"
              >
                200명 더 보기
              </Link>
            )}
          </div>
        </Card>
      </div>
    </>
  );
}
