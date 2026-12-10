import { redirect } from 'next/navigation';

// 가입 없이 바로 데모(전사 종합)로 들어간다
export default async function Home() {
  redirect('/overview');
}
