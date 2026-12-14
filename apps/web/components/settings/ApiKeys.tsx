'use client';

import { Badge, Table, Td, Th } from '@marginproof/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { btn2Cls, btnCls, call, inputCls, Msg } from './api';

export interface KeyView {
  id: number;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

/** 수집 API 키 — 원문은 발급 직후 한 번만 보인다 */
export function ApiKeys({ keys, origin }: { keys: KeyView[]; origin: string }) {
  const router = useRouter();
  const [name, setName] = useState('');
  const [fresh, setFresh] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const create = async () => {
    const r = await call<{ key: string }>('/api/v1/workspace/keys', 'POST', { name: name || '기본 키' });
    if (!r.ok) return setMsg({ ok: false, text: r.error ?? '' });
    setFresh(r.data.key);
    setCopied(false);
    setName('');
    setMsg(null);
    router.refresh();
  };
  const revoke = async (k: KeyView) => {
    if (!window.confirm(`"${k.name}"(${k.prefix}) 키를 폐기할까요? 이 키로 보내는 수집은 바로 거부됩니다.`))
      return;
    const r = await call(`/api/v1/workspace/keys/${k.id}`, 'DELETE');
    setMsg({ ok: r.ok, text: r.ok ? '폐기했습니다.' : (r.error ?? '') });
    router.refresh();
  };
  const sdk = `MARGINPROOF_KEY=${fresh ?? 'mp_live_…'}
MARGINPROOF_ENDPOINT=${origin}/api/v1/ingest/events`;
  return (
    <div className="space-y-3">
      {fresh && (
        <div className="space-y-2 rounded-lg border border-emerald-300 bg-emerald-50 p-4">
          <div className="text-[13px] font-semibold text-emerald-900">
            새 키 — 지금 한 번만 보입니다. 안전한 곳(.env)에 저장하세요.
          </div>
          <div className="flex items-center gap-2">
            <code className="rounded bg-white px-2 py-1 font-mono text-[12px] break-all text-ink">
              {fresh}
            </code>
            <button
              type="button"
              onClick={async () => {
                await navigator.clipboard.writeText(fresh);
                setCopied(true);
              }}
              className={btn2Cls}
            >
              {copied ? '복사됨' : '복사'}
            </button>
          </div>
          <pre className="overflow-auto rounded bg-white p-3 font-mono text-[11px] leading-relaxed text-slate-700">{`# 앱의 .env
${sdk}

// 앱 코드 (packages/sdk)
const mp = new Marginproof({ key: process.env.MARGINPROOF_KEY!, endpoint: process.env.MARGINPROOF_ENDPOINT, service: 'support-bot', userSalt: process.env.MARGINPROOF_SALT });
const res = await mp.track({ traceId, userId }, () => openai.chat.completions.create({ model: 'gpt-4o-mini', messages }));

# 가드레일 프록시 연동 (pre-call 판단 + post-call 보고, 같은 키를 x-api-key로)
curl -X POST ${origin}/api/v1/guardrails/check -H "x-api-key: $MARGINPROOF_KEY" -H 'content-type: application/json' \
  -d '{"user_ref":"<64자 hex>","service":"support-bot","model":"gpt-4o","mode":"downgrade"}'
curl -X POST ${origin}/api/v1/guardrails/report -H "x-api-key: $MARGINPROOF_KEY" -H 'content-type: application/json' \
  -d '{"user_ref":"<64자 hex>","service":"support-bot","model":"gpt-4o","input_tokens":1000,"output_tokens":300}'`}</pre>
        </div>
      )}
      {keys.length > 0 && (
        <Table>
          <thead>
            <tr>
              <Th>이름</Th>
              <Th>키</Th>
              <Th>발급</Th>
              <Th>마지막 사용</Th>
              <Th />
            </tr>
          </thead>
          <tbody>
            {keys.map((k) => (
              <tr key={k.id}>
                <Td>{k.name}</Td>
                <Td className="font-mono text-[12px] text-slate-600">{k.prefix}</Td>
                <Td className="text-slate-600">{k.createdAt.slice(0, 16).replace('T', ' ')}</Td>
                <Td className="text-slate-600">
                  {k.lastUsedAt ? k.lastUsedAt.slice(0, 16).replace('T', ' ') : '—'}
                </Td>
                <Td align="right">
                  {k.revokedAt ? (
                    <Badge tone="muted">폐기됨</Badge>
                  ) : (
                    <button
                      type="button"
                      onClick={() => revoke(k)}
                      className="text-[12px] text-loss hover:underline"
                    >
                      폐기
                    </button>
                  )}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-[12px] text-muted">
          키 이름
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="예: production"
            maxLength={40}
            className={`${inputCls} w-48`}
          />
        </label>
        <button type="button" onClick={create} className={btnCls}>
          새 키 발급
        </button>
      </div>
      <p className="text-[12px] text-muted">
        키는 해시만 저장하므로 잃어버리면 다시 볼 수 없습니다 — 새로 발급하고 옛 키를 폐기하세요. 같은 키를{' '}
        <code>x-api-key</code> 헤더로 보내면 가드레일 판단(check)·보고(report)도 워크스페이스 기준으로
        동작합니다. 키 없이 부르면 check는 데모 데이터로 판단하고, report는 공개 데모 배포에서만 저장됩니다.
        수집 주소: <code>{origin}/api/v1/ingest/events</code> · 설치·코드 예제는{' '}
        <a href="/guide" className="text-accent hover:underline">
          연동 가이드
        </a>
      </p>
      {msg && <Msg ok={msg.ok} text={msg.text} />}
    </div>
  );
}
