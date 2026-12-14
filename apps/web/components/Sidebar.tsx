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
  LogIn,
  LogOut,
  Menu,
  Settings,
  ShieldCheck,
  TrendingUp,
  Users,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, useTransition } from 'react';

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
  authConfigured?: boolean;
  authenticated?: boolean;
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
      const r = await fetch('/api/v1/workspace/mode', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode }),
      });
      if (r.status === 401) {
        router.push(`/login?next=${encodeURIComponent(path || '/overview')}`);
        return;
      }
      router.refresh();
    });
  };
  const logout = () => {
    start(async () => {
      await fetch('/api/v1/admin/session', { method: 'DELETE' });
      await fetch('/api/v1/workspace/mode', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode: 'demo' }),
      });
      router.push('/overview');
      router.refresh();
    });
  };
  const [collapsed, setCollapsed] = useState<boolean | null>(null);
  // 펼쳤을 때만 보이는 요소: 자동이면 lg 이상에서만
  const wide = collapsed === null ? 'hidden lg:block' : collapsed ? 'hidden' : 'block';
  const wideInline = collapsed === null ? 'hidden lg:inline' : collapsed ? 'hidden' : 'inline';
  const toggle = () => setCollapsed((v) => !(v ?? !window.matchMedia('(min-width: 1024px)').matches));
  const [drawer, setDrawer] = useState(false);
  // 페이지 이동하면 드로어 닫기
  const [drawerPath, setDrawerPath] = useState(path);
  if (drawerPath !== path) {
    setDrawerPath(path);
    setDrawer(false);
  }
  // 열려 있을 때 배경 스크롤 잠금 + Esc 닫기
  useEffect(() => {
    if (!drawer) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setDrawer(false);
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKey);
    };
  }, [drawer]);
  // 왼쪽 가장자리에서 오른쪽으로 스와이프하면 열기 (모바일만, 차트·스크롤과 겹치지 않게 가장자리 20px에서 시작할 때만)
  useEffect(() => {
    let startX: number | null = null;
    let startY = 0;
    const onStart = (e: TouchEvent) => {
      const t = e.touches[0];
      startX = t && t.clientX <= 20 && window.matchMedia('(max-width: 767px)').matches ? t.clientX : null;
      startY = t?.clientY ?? 0;
    };
    const onMove = (e: TouchEvent) => {
      if (startX === null) return;
      const t = e.touches[0];
      if (!t) return;
      if (t.clientX - startX > 56 && Math.abs(t.clientY - startY) < 48) {
        setDrawer(true);
        startX = null;
      }
    };
    window.addEventListener('touchstart', onStart, { passive: true });
    window.addEventListener('touchmove', onMove, { passive: true });
    return () => {
      window.removeEventListener('touchstart', onStart);
      window.removeEventListener('touchmove', onMove);
    };
  }, []);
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
          {info.authConfigured &&
            (info.authenticated ? (
              <button
                type="button"
                onClick={logout}
                disabled={pending}
                title="관리자 로그아웃"
                className="mb-1 flex h-9 w-full items-center justify-center gap-2 rounded-lg text-[13px] text-slate-600 hover:bg-slate-100 disabled:opacity-50"
              >
                <LogOut className="size-4 shrink-0" aria-hidden />
                <span className={wideInline}>관리자 로그아웃</span>
              </button>
            ) : (
              <Link
                href={`/login?next=${encodeURIComponent(path || '/overview')}`}
                title="관리자 로그인"
                className="mb-1 flex h-9 w-full items-center justify-center gap-2 rounded-lg text-[13px] text-slate-600 hover:bg-slate-100"
              >
                <LogIn className="size-4 shrink-0" aria-hidden />
                <span className={wideInline}>관리자 로그인</span>
              </Link>
            ))}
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

      {/* 모바일: 상단 바 왼쪽 햄버거 + 왼쪽 드로어 */}
      <button
        type="button"
        onClick={() => setDrawer(true)}
        aria-label="메뉴 열기"
        aria-expanded={drawer}
        className="fixed top-0 left-0 z-30 flex h-16 w-14 items-center justify-center text-ink md:hidden"
      >
        <Menu className="size-6" strokeWidth={1.75} aria-hidden />
      </button>
      <div
        aria-hidden={!drawer}
        onClick={() => setDrawer(false)}
        className={cx(
          'fixed inset-0 z-40 bg-slate-900/40 transition-opacity duration-200 md:hidden',
          drawer ? 'opacity-100' : 'pointer-events-none opacity-0',
        )}
      />
      <aside
        aria-label="주 메뉴"
        aria-hidden={!drawer}
        className={cx(
          'fixed inset-y-0 left-0 z-50 flex w-[280px] max-w-[85vw] flex-col border-r border-line bg-white shadow-xl transition-transform duration-200 ease-out md:hidden',
          drawer ? 'translate-x-0' : '-translate-x-full',
        )}
      >
        <div className="flex h-16 shrink-0 items-center justify-between pr-2 pl-5">
          <Link
            href="/overview"
            onClick={() => setDrawer(false)}
            className="flex items-center gap-2.5"
            tabIndex={drawer ? undefined : -1}
          >
            <ChartNoAxesColumn className="size-5 shrink-0 text-ink" strokeWidth={2} aria-hidden />
            <span className="text-[17px] font-bold tracking-tight text-ink">Marginproof</span>
          </Link>
          <button
            type="button"
            onClick={() => setDrawer(false)}
            aria-label="메뉴 닫기"
            tabIndex={drawer ? undefined : -1}
            className="flex size-11 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100"
          >
            <X className="size-5" aria-hidden />
          </button>
        </div>
        <div className="px-3">
          <fieldset className="m-0 min-w-0 border-0 p-0" aria-label="볼 데이터">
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
                  tabIndex={drawer ? undefined : -1}
                  onClick={() => switchTo(m)}
                  className={cx(
                    'inline-flex h-10 items-center justify-center gap-1.5 rounded-md text-[13px] transition-colors disabled:opacity-60',
                    info.mode === m ? 'bg-ink font-semibold text-white' : 'text-slate-600 hover:bg-slate-100',
                  )}
                >
                  <Icon className="size-4" aria-hidden />
                  {label}
                </button>
              ))}
            </div>
          </fieldset>
        </div>
        <nav className="mt-3 flex flex-1 flex-col gap-1 overflow-y-auto px-3" aria-label="주 메뉴">
          {MENU.map((m) => {
            const active = path === m.href || path.startsWith(`${m.href}/`);
            const Icon = m.icon;
            return (
              <Link
                key={m.href}
                href={m.href}
                aria-current={active ? 'page' : undefined}
                tabIndex={drawer ? undefined : -1}
                onClick={() => setDrawer(false)}
                className={cx(
                  'flex min-h-12 items-center gap-3 rounded-lg px-3 text-[15px] transition-colors',
                  active
                    ? 'bg-slate-200/70 font-semibold text-ink'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-ink',
                )}
              >
                <Icon className="size-5 shrink-0" strokeWidth={1.75} aria-hidden />
                <span className="truncate">{m.label}</span>
                {m.tag && <span className="ml-auto text-[10px] font-medium text-slate-500">{m.tag}</span>}
              </Link>
            );
          })}
        </nav>
        <div className="shrink-0 px-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
          {info.authConfigured &&
            (info.authenticated ? (
              <button
                type="button"
                onClick={logout}
                disabled={pending}
                tabIndex={drawer ? undefined : -1}
                className="mb-2 flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-[14px] text-slate-600 hover:bg-slate-100 disabled:opacity-50"
              >
                <LogOut className="size-5" aria-hidden />
                관리자 로그아웃
              </button>
            ) : (
              <Link
                href={`/login?next=${encodeURIComponent(path || '/overview')}`}
                tabIndex={drawer ? undefined : -1}
                onClick={() => setDrawer(false)}
                className="mb-2 flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-[14px] text-slate-600 hover:bg-slate-100"
              >
                <LogIn className="size-5" aria-hidden />
                관리자 로그인
              </Link>
            ))}
          <div className="rounded-lg border border-line bg-white px-3 py-2.5 text-[11px] leading-relaxed text-muted">
            <div className="truncate font-semibold text-ink">
              {info.mode === 'demo' ? `데모 · ${info.company}(가상)` : info.company}
            </div>
            {info.caption}
          </div>
        </div>
      </aside>
    </>
  );
}
