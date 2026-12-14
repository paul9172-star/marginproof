import { microsToKrw } from '@marginproof/core';
import {
  getCtx,
  getIntegrationHealth,
  getWorkspace,
  kstToday,
  listApiKeys,
  listImports,
  listPrices,
  listWorkspaceServices,
  WORKSPACE_TENANT,
} from '@marginproof/db';
import { Card } from '@marginproof/ui';
import { headers } from 'next/headers';
import { SwitchModeButton } from '@/components/SwitchModeButton';
import { ApiKeys } from '@/components/settings/ApiKeys';
import { ImportsList } from '@/components/settings/ImportsList';
import { IntegrationCheck } from '@/components/settings/IntegrationCheck';
import { PricesEditor } from '@/components/settings/PricesEditor';
import { ServicesEditor } from '@/components/settings/ServicesEditor';
import { SubscriptionsImport } from '@/components/settings/SubscriptionsImport';
import { WorkspaceForm } from '@/components/settings/WorkspaceForm';
import { Toolbar } from '@/components/Toolbar';
import { currentMode, demoOverlayEnabled, workspaceDb } from '@/lib/data';

export const dynamic = 'force-dynamic';

const T = WORKSPACE_TENANT;

export default async function SettingsPage() {
  if ((await currentMode()) === 'demo') {
    return (
      <>
        <Toolbar section="설정" page="내 워크스페이스" showGlobal={false} />
        <div className="px-4 py-5 sm:px-8 sm:py-6">
          <Card title="설정은 「내 데이터」에서 씁니다">
            <p className="mb-4 text-[13px] leading-relaxed text-slate-700">
              지금은 데모(가상 회사 하루마켓)를 보고 있습니다.
              {demoOverlayEnabled()
                ? ' 가드레일 규칙·ROI 가정값 같은 데모 저장은 이 브라우저 전용 임시 복사본에만 반영되고 일정 시간 뒤 초기화됩니다.'
                : ' 데모 숫자는 seed로 고정돼 있어 바꿀 수 없어요.'}{' '}
              내 회사의 서비스·구독 매출·API 키·단가표는 「내 데이터」로 전환해서 설정하세요. 데모는 그대로
              남습니다.
            </p>
            <SwitchModeButton to="workspace">내 데이터로 전환</SwitchModeButton>
          </Card>
        </div>
      </>
    );
  }
  const d = await workspaceDb();
  const ws = (await getWorkspace(d, T))!; // 레이아웃이 없으면 시작 화면을 보여 준다
  const ctx = await getCtx(d);
  const [services, keys, prices, imports, health] = await Promise.all([
    listWorkspaceServices(d, T),
    listApiKeys(d, T),
    listPrices(d, T),
    listImports(d, T),
    getIntegrationHealth(d, T),
  ]);
  const warnCount = health.checks.filter((c) => c.tone === 'warn').length;
  const tenantBudget = (
    (await d.get("SELECT amount_krw FROM budget_rules WHERE tenant_id = ? AND scope_type = 'tenant'", [T])) as
      | { amount_krw: number }
      | undefined
  )?.amount_krw;
  const h = await headers();
  const origin = `${h.get('x-forwarded-proto') ?? 'http'}://${h.get('x-forwarded-host') ?? h.get('host') ?? 'localhost:3000'}`;

  return (
    <>
      <Toolbar section="설정" page={ws.name} showGlobal={false} />
      <div className="space-y-6 px-4 py-5 sm:px-8 sm:py-6">
        <nav className="flex flex-wrap gap-2 text-[12px]" aria-label="설정 목차">
          {[
            ['workspace', '워크스페이스'],
            ['services', `서비스 ${services.length}`],
            ['subscriptions', `구독 매출 ${ws.subscriptions}`],
            ['keys', `API 키 ${ws.activeKeys}`],
            ['check', warnCount ? `연동 확인 · 확인 필요 ${warnCount}` : '연동 확인'],
            ['prices', '단가표'],
            ['imports', `CSV 기록 ${imports.length}`],
          ].map(([id, label]) => (
            <a
              key={id}
              href={`#${id}`}
              className="rounded-md border border-line px-2.5 py-1 text-slate-600 hover:bg-slate-50"
            >
              {label}
            </a>
          ))}
        </nav>
        <Card id="workspace" title="워크스페이스">
          <WorkspaceForm
            name={ws.name}
            usdKrw={ws.usdKrw}
            month={ws.month}
            months={ws.months}
            thisMonth={kstToday().slice(0, 7)}
            budgetKrw={tenantBudget === undefined ? null : Number(tenantBudget)}
          />
        </Card>
        <Card id="services" title="서비스(AI 기능)">
          <ServicesEditor services={services} models={prices.map((p) => p.model)} />
        </Card>
        <Card id="subscriptions" title="구독 매출">
          <SubscriptionsImport total={ws.subscriptions} services={services.map((s) => s.slug)} />
        </Card>
        <Card id="keys" title="API 키(SDK·수집 API)">
          <ApiKeys keys={keys} origin={origin} />
        </Card>
        <Card id="check" title="연동 확인 — 데이터가 제대로 들어오고 있나요?">
          <IntegrationCheck initial={health} usdKrw={ws.usdKrw} />
        </Card>
        <Card id="prices" title="단가표">
          <PricesEditor prices={prices} today={ctx.today} />
        </Card>
        <Card id="imports" title="CSV 가져오기 기록">
          <ImportsList
            imports={imports.map((i) => ({
              id: i.id,
              fileName: i.fileName,
              requests: i.requests,
              tasks: i.tasks,
              calls: i.calls,
              perCallTasks: i.perCallTasks,
              costKrw: microsToKrw(i.costMicros, ws.usdKrw),
              periodFrom: i.periodFrom,
              periodTo: i.periodTo,
              createdAt: i.createdAt,
            }))}
          />
        </Card>
      </div>
    </>
  );
}
