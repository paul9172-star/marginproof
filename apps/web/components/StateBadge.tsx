import type { UserState } from '@marginproof/core';
import { USER_STATE_LABEL } from '@marginproof/core';
import { Badge, type BadgeTone } from '@marginproof/ui';

const TONE: Record<UserState, BadgeTone> = {
  deficit: 'loss',
  watch: 'warn',
  normal: 'positive',
  pending: 'muted',
  downgraded: 'info',
  excluded: 'neutral',
};

export function StateBadge({ state, reason }: { state: UserState; reason?: 'sample' | 'new_user' }) {
  const title =
    state === 'pending'
      ? reason === 'new_user'
        ? '가입 7일 미만 — 첫 주는 사용 패턴이 아니다'
        : '최소 표본 미달(30일 환산 20콜 · 월 ₩1,000)'
      : undefined;
  return (
    <Badge tone={TONE[state]} title={title}>
      {USER_STATE_LABEL[state]}
      {state === 'pending' && reason && (
        <span className="font-normal">· {reason === 'new_user' ? '신규' : '표본'}</span>
      )}
    </Badge>
  );
}
