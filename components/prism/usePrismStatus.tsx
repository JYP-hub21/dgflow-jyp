'use client';

import { useEffect, useState } from 'react';
import { KeyRound } from 'lucide-react';
import { useCurrentUser } from '@/components/layout/CurrentUser';
import { AI_KEY_HOW, AI_KEY_NOTICE } from '@/lib/ai/notice';
import { cn } from '@/lib/utils';

/**
 * DG 프리즘을 지금 쓸 수 있는지 (2026-12-14) — AI 키가 없거나 만료됐으면 오류 대신 안내를 보이고 입력을 막는다.
 * 회사 계정으로 이관하면서 회사 키를 연결할 예정이라, 그때까지 쓰는 장치. 키를 넣으면 코드 수정 없이 다시 열린다.
 *
 * 화면 여러 곳이 같이 쓰므로 한 번만 묻고(5분 기억), 실제 호출이 키 오류(code 'ai_key')로 끝나면 바로 '안 됨' 으로 바꾼다.
 * 확인 자체가 안 되면(네트워크) 막지 않는다 — 실제 호출에서 오류가 나면 그때 알린다.
 */
const TTL = 5 * 60_000;
let known: { available: boolean; at: number } | null = null;
let pending: Promise<boolean> | null = null;
const listeners = new Set<(v: boolean) => void>();

function set(available: boolean) {
  known = { available, at: Date.now() };
  listeners.forEach(f => f(available));
}

export function checkPrism(): Promise<boolean> {
  if (known && Date.now() - known.at < TTL) return Promise.resolve(known.available);
  if (!pending) {
    pending = fetch('/api/prism/status', { cache: 'no-store' })
      .then(r => (r.ok ? r.json() : { available: true }))
      .then((j: { available?: boolean }) => j.available !== false)
      .catch(() => true)
      .then(v => { set(v); pending = null; return v; });
  }
  return pending;
}

/** 서버가 키 오류(code 'ai_key')로 답했을 때 */
export function markPrismUnavailable() {
  set(false);
}

/** 서버 답이 키 오류인지 */
export function isKeyError(body: unknown): boolean {
  return !!body && typeof body === 'object' && (body as { code?: unknown }).code === 'ai_key';
}

/** null = 아직 확인 중, true = 쓸 수 있음, false = 키 연결 전 */
export function usePrismAvailable(): boolean | null {
  const [available, setAvailable] = useState<boolean | null>(known && Date.now() - known.at < TTL ? known.available : null);
  useEffect(() => {
    let alive = true;
    const on = (v: boolean) => { if (alive) setAvailable(v); };
    listeners.add(on);
    void checkPrism().then(on);
    return () => { alive = false; listeners.delete(on); };
  }, []);
  return available;
}

/** 키 연결 전 안내 — 관리자에게만 연결 방법을 한 줄 더 보인다 */
export function PrismKeyNotice({ detail, className }: { detail?: string; className?: string }) {
  const user = useCurrentUser();
  return (
    <div role="status" className={cn('flex gap-2.5 rounded-xl border border-brand-600/25 bg-brand-50 px-3.5 py-3', className)}>
      <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-brand-700" />
      <div className="min-w-0 space-y-0.5">
        <p className="break-keep text-sm font-semibold text-brand-900">{AI_KEY_NOTICE}</p>
        {detail && <p className="break-keep text-xs text-muted-foreground">{detail}</p>}
        {user?.role === 'master' && <p className="break-keep text-xs text-muted-foreground">관리자 안내: {AI_KEY_HOW}</p>}
      </div>
    </div>
  );
}
