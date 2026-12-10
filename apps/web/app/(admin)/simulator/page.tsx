import { getCtx, getFrontier, getSimulatorBase } from '@marginproof/db';
import { Card, EmptyState } from '@marginproof/ui';
import { FrontierChart } from '@/components/FrontierChart';
import { ServiceSelect } from '@/components/ServiceSelect';
import { ApplyRulesButton, SimulatorPanel } from '@/components/SimulatorPanel';
import { Toolbar } from '@/components/Toolbar';
import { db, SERVICE_OPTIONS } from '@/lib/data';

export const dynamic = 'force-dynamic';

export default async function SimulatorPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const sp = await searchParams;
  const slug = sp.service ?? 'resume';
  const d = await db();
  const ctx = await getCtx(d);
  const base = await getSimulatorBase(d, slug, ctx);
  const frontier = await getFrontier(d, slug, ctx);
  return (
    <>
      <Toolbar
        section="절감 시뮬레이터"
        page="모델 교체 및 적자 방어"
        showGlobal={false}
        showActions={false}
        extra={
          <>
            <ServiceSelect value={slug} options={SERVICE_OPTIONS} basePath="/simulator" />
            <span
              className="inline-flex h-9 items-center rounded-lg border border-line px-3 text-[13px] text-ink"
              title={`이번 달 ${ctx.elapsedDays}일 실측 토큰 프로파일을 월(${ctx.monthDays}일)로 환산`}
            >
              <span className="text-slate-500">기준:&nbsp;</span>최근 {ctx.elapsedDays}일 실측 → 월 환산
            </span>
            <ApplyRulesButton />
          </>
        }
      />
      <div className="space-y-6 px-8 py-6">
        {base ? (
          <SimulatorPanel key={slug} base={base} />
        ) : (
          <EmptyState
            title="시뮬레이션할 표본이 없습니다"
            body="경과 3일 이상, 업무 1건 이상이 필요합니다."
          />
        )}
        {frontier && (
          <Card
            title="비용-품질 프론티어"
            action={
              <span className="text-[12px] text-muted">
                회의는 이 한 장으로 — 프론티어 위 모델은 교체 후보
              </span>
            }
          >
            <FrontierChart data={frontier} />
          </Card>
        )}
      </div>
    </>
  );
}
