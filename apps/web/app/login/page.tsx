import { redirect } from 'next/navigation';
import { AdminLoginForm } from '@/components/AdminLoginForm';
import { adminAuthConfigured, safeNextPath } from '@/lib/admin-auth';

export const dynamic = 'force-dynamic';

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const next = safeNextPath((await searchParams).next);
  if (!adminAuthConfigured()) redirect(next);
  return <AdminLoginForm next={next} />;
}
