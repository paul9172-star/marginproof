import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Marginproof — AI 원가·마진 어드민',
  description: 'AI 기능의 업무 1건 원가와 AI 원가 차감 마진을 원화로 보는 B2B 어드민',
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ko">
      <body>{children}</body>
    </html>
  );
}
