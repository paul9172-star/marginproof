'use client';

import { cx } from '@marginproof/ui';
import {
  BookOpen,
  ChartNoAxesColumn,
  ChevronsLeft,
  ChevronsRight,
  Code,
  Database,
  FlaskConical,
  Layers,
  LayoutGrid,
  Settings,
  ShieldCheck,
  TrendingUp,
  Users,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';

const MENU: { href: string; label: string; icon: typeof LayoutGrid; tag?: string }[] = [
  { href: '/overview', label: '전사 종합', icon: LayoutGrid },
  { href: '/services', label: '서비스별 원가', icon: Layers },
  { href: '/users', label: '적자 유저 관리', icon: Users },
  { href: '/simulator', label: '절감 시뮬레이터', icon: TrendingUp },
  { href: '/pr', label: 'PR 원가 감시', icon: Code },
  { href: '/budget', label: '예산·가드레일', icon: ShieldCheck },
  { href: '/guide', label: '연동 가이드', icon: BookOpen },
  { href: '/settings', label: '설정', icon: Settings },
];

export interface SidebarInfo {
  mode: 'demo' | 'workspace';
  company: string;
  /** 사이드바 아래 카드 둘째 줄 */
  caption: string;
}

/**
 * 접힘 상태: null = 자동(1024px 미만이면 접힘, CSS만으로 처리 → 깜빡임·하이드레이션 차이 없음),
 * true/false = 사용자가 버튼으로 고른 값.
 */
export function Sidebar({ info }: { info: SidebarInfo }) {
  const path = usePathname();
  const router = useRouter();
  const [pending, start] = useTransition();
  const switchTo = (mode: 'demo' | 'workspace') => {
    if (mode === info.mode) return;
    start(async () => {
      await fetch('/api/v1/workspace/mode', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode }),
      });
      router.refresh();
    });
  };
  const [collapsed, setCollapsed] = useState<boolean | null>(null);
  // 펼쳤을 때만 보이는 요소: 자동이면 lg 이상에서만
  const wide = collapsed === null ? 'hidden lg:block' : collapsed ? 'hidden' : 'block';
  const wideInline = collapsed === null ? 'hidden lg:inline' : collapsed ? 'hidden' : 'inline';
  const toggle = () => setCollapsed((v) => !(v ?? !window.matchMedia('(min-width: 1024px)').matches));
  return (
    <>
      <aside
        className={cx(
          'sticky top-0 hidden h-screen shrink-0 flex-col md:flex border-r border-line bg-side transition-[width] duration-150',
          collapsed === null ? 'w-[68px] lg:w-[232px]' : collapsed ? 'w-[68px]' : 'w-[232px]',
        )}
      >
        <Link href="/overview" className="flex h-16 items-center gap-2.5 px-5">
          <ChartNoAxesColumn className="size-5 shrink-0 text-ink" strokeWidth={2} aria-hidden />
          <span className={cx('text-[17px] font-bold tracking-tight text-ink', wideInline)}>Marginproof</span>
        </Link>
        <div className="px-3">
          <fieldset className={cx('m-0 min-w-0 border-0 p-0', wide)} aria-label="볼 데이터">
            <div className="grid grid-cols-2 gap-0.5 rounded-lg border border-line bg-white p-0.5">
              {(
                [
                  ['demo', '데모', FlaskConical],
                  ['workspace', '내 데이터', Database],
                ] as const
              ).map(([m, label, Icon]) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={info.mode === m}
                  disabled={pending}
                  onClick={() => switchTo(m)}
                  className={cx(
                    'inline-flex h-8 items-center justify-center gap-1.5 rounded-md text-[12px] transition-colors disabled:opacity-60',
                    info.mode === m ? 'bg-ink font-semibold text-white' : 'text-slate-600 hover:bg-slate-100',
                  )}
                >
                  <Icon className="size-3.5" aria-hidden />
                  {label}
                </button>
              ))}
            </div>
          </fieldset>
          <button
            type="button"
            title={info.mode === 'demo' ? '내 데이터로 전환' : '데모로 전환'}
            aria-label={info.mode === 'demo' ? '내 데이터로 전환' : '데모로 전환'}
            onClick={() => switchTo(info.mode === 'demo' ? 'workspace' : 'demo')}
            className={cx(
              'h-9 w-full items-center justify-center rounded-lg border border-line text-slate-600 hover:bg-slate-100',
              collapsed === null ? 'flex lg:hidden' : collapsed ? 'flex' : 'hidden',
            )}
          >
            {info.mode === 'demo' ? <FlaskConical className="size-4" /> : <Database className="size-4" />}
          </button>
        </div>
        <nav className="mt-3 flex flex-1 flex-col gap-1 px-3" aria-label="주 메뉴">
          {MENU.map((m) => {
            const active = path === m.href || path.startsWith(`${m.href}/`);
            const Icon = m.icon;
            return (
              <Link
                key={m.href}
                href={m.href}
                title={m.label}
                aria-current={active ? 'page' : undefined}
                className={cx(
                  'flex h-10 items-center gap-3 rounded-lg px-3 text-[14px] transition-colors',
                  active
                    ? 'bg-slate-200/70 font-semibold text-ink'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-ink',
                )}
              >
                <Icon className="size-[18px] shrink-0" strokeWidth={1.75} aria-hidden />
                <span className={cx('truncate', wideInline)}>{m.label}</span>
                {m.tag && (
                  <span className={cx('ml-auto text-[10px] font-medium text-slate-500', wideInline)}>
                    {m.tag}
                  </span>
                )}
              </Link>
            );
          })}
        </nav>
        <div className="px-3 pb-4">
          <div
            className={cx(
              'mb-3 rounded-lg border border-line bg-white px-3 py-2.5 text-[11px] leading-relaxed text-muted',
              wide,
            )}
          >
            <div className="truncate font-semibold text-ink">
              {info.mode === 'demo' ? `데모 · ${info.company}(가상)` : info.company}
            </div>
            {info.caption}
          </div>
          <button
            type="button"
            onClick={toggle}
            className="flex h-9 w-full items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
            aria-label="사이드바 접기/펼치기"
            aria-expanded={collapsed === null ? undefined : !collapsed}
          >
            <ChevronsLeft
              className={cx(
                'size-4',
                collapsed === null ? 'hidden lg:block' : collapsed ? 'hidden' : 'block',
              )}
            />
            <ChevronsRight
              className={cx('size-4', collapsed === null ? 'lg:hidden' : collapsed ? 'block' : 'hidden')}
            />
          </button>
        </div>
      </aside>

      {/* 모바일 하단 내비게이션 */}
      <nav
        aria-label="주 메뉴"
        className="fixed inset-x-0 bottom-0 z-30 flex items-stretch gap-0.5 overflow-x-auto border-t border-line bg-white/95 px-2 pt-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom))] backdrop-blur md:hidden"
      >
        {MENU.map((m) => {
          const active = path === m.href || path.startsWith(`${m.href}/`);
          const Icon = m.icon;
          return (
            <Link
              key={m.href}
              href={m.href}
              aria-current={active ? 'page' : undefined}
              className={cx(
                'flex min-h-11 min-w-[52px] flex-1 flex-col items-center justify-center gap-0.5 rounded-lg px-1 py-1 text-[10px] leading-tight whitespace-nowrap',
                active ? 'bg-slate-200/70 font-semibold text-ink' : 'text-slate-600',
              )}
            >
              <Icon className="size-5 shrink-0" strokeWidth={1.75} aria-hidden />
              {m.label.replace(' 관리', '').replace(' 원가', '')}
            </Link>
          );
        })}
        <button
          type="button"
          onClick={() => switchTo(info.mode === 'demo' ? 'workspace' : 'demo')}
          disabled={pending}
          className="flex min-h-11 min-w-[52px] flex-1 flex-col items-center justify-center gap-0.5 rounded-lg px-1 py-1 text-[10px] leading-tight whitespace-nowrap text-slate-600 disabled:opacity-60"
        >
          {info.mode === 'demo' ? <FlaskConical className="size-5" /> : <Database className="size-5" />}
          {info.mode === 'demo' ? '내 데이터' : '데모'}
        </button>
      </nav>
    </>
  );
}
