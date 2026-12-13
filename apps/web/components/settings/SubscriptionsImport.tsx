'use client';

import { detectDelimiter, normalizeHeader, parseCsv } from '@marginproof/core';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { btn2Cls, btnCls, call, inputCls, Msg } from './api';

type Field = 'user' | 'service' | 'plan' | 'fee' | 'period' | 'started' | 'status' | 'seats';
const FIELDS: { key: Field; label: string; required?: boolean; aliases: string[] }[] = [
  {
    key: 'user',
    label: '유저 ID',
    required: true,
    aliases: [
      'user_ref',
      'user_id',
      'userid',
      'user',
      'customer_id',
      'member_id',
      'email',
      'account_id',
      '유저',
      '회원',
      '회원id',
      '사용자',
    ],
  },
  {
    key: 'service',
    label: '서비스',
    required: true,
    aliases: ['service', 'product', 'service_slug', '서비스', '상품'],
  },
  { key: 'plan', label: '요금제', required: true, aliases: ['plan', 'plan_name', 'tier', '요금제', '플랜'] },
  {
    key: 'fee',
    label: '구독료(원)',
    required: true,
    aliases: ['fee_krw', 'monthly_fee', 'fee', 'price', 'amount', 'mrr', '구독료', '금액', '월요금'],
  },
  { key: 'period', label: '청구 주기', aliases: ['billing_period', 'period', 'interval', 'cycle', '주기'] },
  {
    key: 'started',
    label: '시작일',
    aliases: ['started_at', 'start_date', 'subscribed_at', 'created_at', '시작일', '가입일'],
  },
  { key: 'status', label: '상태', aliases: ['status', '상태'] },
  { key: 'seats', label: '좌석 수', aliases: ['seats', 'quantity', 'qty', '좌석'] },
];
const SALT_KEY = 'mp_user_salt';
const HEX64 = /^[0-9a-f]{64}$/i;

/** SDK(hmacSha256Hex)와 같은 계산 — 브라우저 WebCrypto */
async function hmacHex(salt: string, value: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(salt),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(value));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, '0')).join('');
}

const TEMPLATE = `user_id,service,plan,monthly_fee,billing_period,started_at,status
user-1001,support-bot,Pro,29000,monthly,2026-11-03,active
user-1002,support-bot,Basic,9900,monthly,2026-12-01,active
`;

function normPeriod(v: string) {
  const s = v.toLowerCase();
  return /year|annual|연/.test(s) ? 'annual' : 'monthly';
}
function normStatus(v: string) {
  const s = v.toLowerCase();
  if (/cancel|해지|취소/.test(s)) return 'canceled';
  if (/trial|체험/.test(s)) return 'trial';
  if (/past|연체/.test(s)) return 'past_due';
  return 'active';
}
function normDate(v: string): string | undefined {
  const m = /(\d{4})[-./](\d{1,2})[-./](\d{1,2})/.exec(v);
  return m ? `${m[1]}-${m[2]!.padStart(2, '0')}-${m[3]!.padStart(2, '0')}` : undefined;
}

/** 구독 매출 CSV → 유저 ID는 브라우저에서 HMAC 해서 보낸다(원문 ID·이메일은 서버에 가지 않는다) */
export function SubscriptionsImport({ total, services }: { total: number; services: string[] }) {
  const router = useRouter();
  const [salt, setSalt] = useState('');
  const [rows, setRows] = useState<string[][] | null>(null);
  const [fileName, setFileName] = useState('');
  const [map, setMap] = useState<Partial<Record<Field, number>>>({});
  const [mode, setMode] = useState<'replace' | 'append'>('replace');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    try {
      setSalt(localStorage.getItem(SALT_KEY) ?? '');
    } catch {}
  }, []);
  const headers = rows?.[0] ?? [];
  const body = rows?.slice(1).filter((r) => r.some((c) => c.trim())) ?? [];
  const userIdx = map.user;
  const alreadyHashed =
    userIdx !== undefined &&
    body.length > 0 &&
    body.slice(0, 50).every((r) => HEX64.test((r[userIdx] ?? '').trim()));
  const missing = FIELDS.filter((f) => f.required && map[f.key] === undefined);

  const onFile = async (f: File) => {
    const text = await f.text();
    const parsed = parseCsv(text, detectDelimiter(text));
    const h = (parsed[0] ?? []).map(normalizeHeader);
    const m: Partial<Record<Field, number>> = {};
    for (const fd of FIELDS) {
      const i = h.findIndex((x) => fd.aliases.includes(x));
      if (i >= 0) m[fd.key] = i;
    }
    setRows(parsed);
    setMap(m);
    setFileName(f.name);
    setMsg(null);
  };

  const upload = async () => {
    if (!rows || missing.length) return;
    if (!alreadyHashed && !salt.trim()) {
      setMsg({
        ok: false,
        text: 'SDK에 넣은 userSalt와 같은 값을 입력하세요(유저 ID를 같은 방식으로 바꾸기 위해).',
      });
      return;
    }
    setBusy(true);
    try {
      localStorage.setItem(SALT_KEY, salt);
    } catch {}
    const get = (r: string[], k: Field) => (map[k] === undefined ? '' : (r[map[k]!] ?? '').trim());
    const out = [];
    for (const r of body) {
      const uid = get(r, 'user');
      if (!uid) continue;
      out.push({
        userRef: alreadyHashed ? uid.toLowerCase() : await hmacHex(salt, uid),
        service: get(r, 'service'),
        plan: get(r, 'plan'),
        feeKrw: Math.round(Number(get(r, 'fee').replace(/[₩,\s원]/g, '')) || 0),
        billingPeriod: map.period === undefined ? 'monthly' : normPeriod(get(r, 'period')),
        startedAt: map.started === undefined ? undefined : normDate(get(r, 'started')),
        status: map.status === undefined ? 'active' : normStatus(get(r, 'status')),
        seats: map.seats === undefined ? 1 : Math.max(1, Number(get(r, 'seats')) || 1),
      });
    }
    const res = await call<{
      accepted: number;
      rejected: { index: number; errors: string[] }[];
      unknownServices: string[];
      total: number;
    }>('/api/v1/workspace/subscriptions', 'POST', { rows: out, mode });
    setBusy(false);
    const d = res.data;
    const extra = d.unknownServices?.length
      ? ` · 등록되지 않은 서비스: ${d.unknownServices.join(', ')}(먼저 서비스 등록)`
      : '';
    const rej = d.rejected?.length ? ` · 거부 ${d.rejected.length}행(예: ${d.rejected[0]!.errors[0]})` : '';
    setMsg({
      ok: res.ok,
      text: res.ok
        ? `저장 ${d.accepted}건 · 전체 ${d.total}건${rej}${extra}`
        : `${res.error ?? ''}${rej}${extra}`,
    });
    if (res.ok) {
      setRows(null);
      router.refresh();
    }
  };

  const download = () => {
    const url = URL.createObjectURL(new Blob([TEMPLATE], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'marginproof-subscriptions-template.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-3">
      <p className="text-[13px] leading-relaxed text-slate-700">
        유저별 AI 원가 차감 마진 = 구독료 − 그 유저의 AI 원가. 지금 등록된 구독{' '}
        <b>{total.toLocaleString('ko-KR')}건</b>. 결제 시스템에서 구독 목록을 CSV로 내려받아 올리세요. 유저
        ID는 <b>이 브라우저에서</b> SDK와 같은 salt로 HMAC-SHA256 해서 보내므로 원래 ID·이메일은 서버에 가지
        않습니다.
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-[12px] text-muted">
          userSalt(SDK와 같은 값 · 이 브라우저에만 저장)
          <input
            type="password"
            value={salt}
            onChange={(e) => setSalt(e.target.value)}
            autoComplete="off"
            className={`${inputCls} w-64`}
          />
        </label>
        <label className={`${btn2Cls} cursor-pointer`}>
          CSV 선택
          <input
            type="file"
            accept=".csv,.tsv,text/csv"
            className="sr-only"
            onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])}
          />
        </label>
        <button type="button" onClick={download} className={btn2Cls}>
          양식 받기
        </button>
      </div>
      {rows && (
        <div className="space-y-3 rounded-lg border border-line bg-canvas p-4">
          <div className="text-[13px]">
            <b>{fileName}</b> · {body.length.toLocaleString('ko-KR')}행{' '}
            {alreadyHashed && (
              <span className="text-positive">· 유저 ID가 이미 64자 해시라 그대로 보냅니다</span>
            )}
          </div>
          <div className="flex flex-wrap gap-3">
            {FIELDS.map((f) => (
              <label key={f.key} className="flex flex-col gap-1 text-[12px] text-muted">
                {f.label}
                {f.required ? ' *' : ''}
                <select
                  value={map[f.key] ?? -1}
                  onChange={(e) =>
                    setMap((m) => ({
                      ...m,
                      [f.key]: Number(e.target.value) < 0 ? undefined : Number(e.target.value),
                    }))
                  }
                  className={`${inputCls} w-40`}
                >
                  <option value={-1}>— 없음 —</option>
                  {headers.map((h, i) => (
                    <option key={`${h}-${i}`} value={i}>
                      {h}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-3 text-[13px]">
            <label className="flex items-center gap-1.5">
              <input type="radio" checked={mode === 'replace'} onChange={() => setMode('replace')} />
              기존 구독을 이 목록으로 바꾸기
            </label>
            <label className="flex items-center gap-1.5">
              <input type="radio" checked={mode === 'append'} onChange={() => setMode('append')} />
              추가하기
            </label>
            <button type="button" onClick={upload} disabled={busy || missing.length > 0} className={btnCls}>
              {busy ? '저장 중…' : '구독 저장'}
            </button>
          </div>
          {missing.length > 0 && (
            <p className="text-[12px] text-loss">
              필수 컬럼을 골라 주세요: {missing.map((m) => m.label).join(', ')}
            </p>
          )}
          {services.length > 0 && (
            <p className="text-[12px] text-muted">
              서비스 컬럼 값은 등록한 서비스의 slug 또는 이름: {services.join(', ')}
            </p>
          )}
        </div>
      )}
      {msg && <Msg ok={msg.ok} text={msg.text} />}
    </div>
  );
}
