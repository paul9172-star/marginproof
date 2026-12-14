import { cookies } from 'next/headers';
import Link from 'next/link';
import { Sidebar } from '@/components/Sidebar';
import { WorkspaceOnboarding } from '@/components/WorkspaceOnboarding';
import { ADMIN_COOKIE, adminAuthConfigured, verifyAdminSessionToken } from '@/lib/admin-auth';
import { shell } from '@/lib/data';

const ymd = (d: string) =>
  `${Number(d.slice(0, 4))}년 ${Number(d.slice(5, 7))}월 ${Number(d.slice(8, 10))}일`;

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const s = await shell();
  const caption =
    s.mode === 'demo'
      ? `seed 42 · ${s.to ? ymd(s.to) : ''} 기준`
      : !s.workspace
        ? '아직 만들지 않음'
        : s.isCurrentMonth
          ? `${s.month.replace('-', '년 ')}월 · 오늘 ${s.today?.slice(5).replace('-', '/')}`
          : `${s.month.replace('-', '년 ')}월(지난달 확정)`;
  const empty = s.mode === 'workspace' && s.workspace && s.workspace.calls === 0;
  const authConfigured = adminAuthConfigured();
  const authenticated =
    !authConfigured || verifyAdminSessionToken((await cookies()).get(ADMIN_COOKIE)?.value);
  return (
    <div className="flex min-h-screen bg-white">
      <Sidebar info={{ mode: s.mode, company: s.company, caption, authConfigured, authenticated }} />
      <main className="min-w-0 flex-1">
        {s.mode === 'workspace' && !s.workspace ? (
          <WorkspaceOnboarding unavailable={s.unavailable} />
        ) : (
          <>
            {empty && (
              <div className="border-b border-amber-200 bg-amber-50 px-4 py-2.5 max-md:pl-14 sm:px-8 text-[13px] text-amber-900">
                아직 사용량 데이터가 없습니다.{' '}
                <Link href="/settings" className="font-semibold underline underline-offset-2">
                  설정
                </Link>
                에서 서비스를 등록하고 API 키로 SDK를 연결하거나,{' '}
                <Link href="/import" className="font-semibold underline underline-offset-2">
                  CSV를 올려
                </Link>{' '}
                지난 사용량을 채우세요.
              </div>
            )}
            {children}
          </>
        )}
      </main>
    </div>
  );
}
