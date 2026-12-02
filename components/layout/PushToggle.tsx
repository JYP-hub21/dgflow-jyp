'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Bell, BellRing, Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';

/** 서버 키(base64url) → 브라우저가 받는 모양 */
function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/**
 * 알림 받기 — 새 발주서(담당자) · 새 작업의뢰서(생산관리부)가 오면 화면을 켜 두지 않아도 폰 · PC 로 알린다 (lib/push/server.ts).
 * 권한 창은 사람이 버튼을 눌러야 뜬다. 서버에 표 · 키가 아직 없거나 이 브라우저가 알림을 못 받으면 아무것도 보이지 않는다.
 * 아이폰은 홈 화면에 설치한 앱에서만 알림을 받는다 — 사파리 탭에서는 버튼이 안 보이고 위의 설치 안내가 먼저다.
 */
export default function PushToggle() {
  const [state, setState] = useState<'hidden' | 'off' | 'on' | 'blocked'>('hidden');
  const [publicKey, setPublicKey] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return;
    let alive = true;
    (async () => {
      const info = await fetch('/api/push').then(r => (r.ok ? r.json() : null)).catch(() => null);
      if (!alive || !info?.available || !info.publicKey) return;
      setPublicKey(info.publicKey);
      const reg = await navigator.serviceWorker.getRegistration();
      if (!alive || !reg) return; // 서비스 워커는 운영에서만 등록한다
      if (Notification.permission === 'denied') { setState('blocked'); return; }
      const sub = await reg.pushManager.getSubscription();
      // 이미 켠 기기 — 계정을 바꿔 로그인했을 수 있어 지금 계정에 다시 잇는다
      if (sub) await fetch('/api/push', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscription: sub.toJSON() }) }).catch(() => null);
      if (alive) setState(sub ? 'on' : 'off');
    })();
    return () => { alive = false; };
  }, []);

  async function turnOn() {
    setBusy(true);
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        if (permission === 'denied') setState('blocked');
        toast.info('알림을 허용해야 받을 수 있습니다.');
        return;
      }
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
      const res = await fetch('/api/push', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscription: sub.toJSON() }) });
      if (!res.ok) {
        await sub.unsubscribe().catch(() => {});
        toast.error((await res.json().catch(() => ({}))).error ?? '알림을 켜지 못했습니다.');
        return;
      }
      setState('on');
      toast.success('이 기기에서 알림을 받습니다. 새 발주서 · 작업의뢰서가 오면 알려 드립니다.');
    } catch {
      toast.error('알림을 켜지 못했습니다. 잠시 뒤 다시 시도하세요.');
    } finally {
      setBusy(false);
    }
  }

  async function turnOff() {
    setBusy(true);
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = await reg?.pushManager.getSubscription();
      if (sub) {
        await fetch('/api/push', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint: sub.endpoint }) }).catch(() => null);
        await sub.unsubscribe().catch(() => {});
      }
      setState('off');
      toast.success('이 기기의 알림을 껐습니다.');
    } finally {
      setBusy(false);
    }
  }

  if (state === 'hidden') return null;
  if (state === 'blocked') {
    return (
      <p className="mb-1 rounded-lg bg-muted px-3 py-2 text-xs leading-relaxed text-muted-foreground">
        이 기기에서 알림이 차단되어 있습니다. 브라우저의 사이트 설정에서 알림을 허용하면 받을 수 있습니다.
      </p>
    );
  }
  const on = state === 'on';
  return (
    <button type="button" disabled={busy} onClick={on ? turnOff : turnOn} aria-pressed={on}
      className={cn('mb-1 flex h-11 w-full items-center gap-2 rounded-lg px-3 text-sm font-semibold ring-1 disabled:opacity-60',
        on ? 'bg-sidebar-accent/60 text-foreground ring-sidebar-border' : 'bg-brand-50 text-brand-800 ring-brand-600/20')}>
      {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : on ? <BellRing className="h-4 w-4" /> : <Bell className="h-4 w-4" />}
      {on ? '알림 받는 중' : '새 발주서 · 작업의뢰서 알림 받기'}
      {on && <span className="ml-auto text-xs font-medium text-muted-foreground">끄기</span>}
    </button>
  );
}
