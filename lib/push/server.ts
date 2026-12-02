import type { SupabaseClient } from '@supabase/supabase-js';
import webpush from 'web-push';
import { hasPermission } from '@/lib/auth/role-guard';
import { deptOf } from '@/lib/departments';
import { isMissingTable } from '@/lib/production/bokcheung-store';

/**
 * 폰 · PC 알림(web push) — 서버 전용.
 *
 * 2026-11-16 사용자 "나중에 발주서 도착하면 폰으로도 알림 가게". 메뉴 옆 숫자(lib/notifications.ts)와 같은 일을 화면을 켜 두지 않아도 알린다:
 *   · 발주서 접수 · 담당자 변경 → 지목된 담당자
 *   · 작업의뢰서 등록(오창공장) → 생산관리부 · 생산부
 * 켜려면 두 가지가 있어야 한다 — 표 dgflow_push_subscriptions(마이그레이션 028)와 서버 키(VAPID) 한 쌍
 * (NEXT_PUBLIC_VAPID_PUBLIC_KEY · VAPID_PRIVATE_KEY). 둘 중 하나라도 없으면 아무 일도 하지 않는다(화면에도 버튼이 안 보인다).
 * 알림은 덤이다 — 못 보내도 원래 하던 일(접수 · 등록)은 그대로 끝난다. 그래서 여기 함수는 던지지 않는다.
 */
export const PUSH_TABLE = 'dgflow_push_subscriptions';

const PUBLIC_KEY = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? '';
const PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY ?? '';
/** VAPID 가 요구하는 연락처 — 사람 주소 대신 서비스 주소 */
const SUBJECT = process.env.VAPID_SUBJECT || 'https://dgflow-jyp.vercel.app';

export const pushPublicKey = () => PUBLIC_KEY;
export const pushConfigured = () => !!PUBLIC_KEY && !!PRIVATE_KEY;

export interface PushMessage {
  title: string;
  body: string;
  /** 누르면 열 화면 (사이트 안 주소) */
  url: string;
  /** 같은 tag 의 알림은 하나로 겹친다 */
  tag?: string;
}

/** 표가 있고 키가 있나 — 화면이 '알림 받기' 버튼을 보일지 정한다 */
export async function pushAvailable(supabase: SupabaseClient): Promise<boolean> {
  if (!pushConfigured()) return false;
  const { error } = await supabase.from(PUSH_TABLE).select('id', { count: 'exact', head: true });
  return !error || !isMissingTable(error);
}

/** 그 사람들의 모든 기기로 보낸다. 기기가 구독을 끊었으면(404 · 410) 그 줄을 지운다 */
export async function sendPush(supabase: SupabaseClient, userIds: (string | null | undefined)[], message: PushMessage): Promise<number> {
  const ids = [...new Set(userIds.filter((v): v is string => !!v))];
  if (!pushConfigured() || ids.length === 0) return 0;
  try {
    const { data, error } = await supabase.from(PUSH_TABLE).select('id, endpoint, p256dh, auth').in('user_id', ids);
    if (error || !data?.length) return 0;
    webpush.setVapidDetails(SUBJECT, PUBLIC_KEY, PRIVATE_KEY);
    const payload = JSON.stringify(message);
    const gone: string[] = [];
    let sent = 0;
    await Promise.all(data.map(async sub => {
      try {
        await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload, { TTL: 6 * 3600 });
        sent++;
      } catch (e) {
        const status = (e as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) gone.push(sub.id as string);
        else console.warn('[push] 보내지 못함', status ?? (e instanceof Error ? e.message : e));
      }
    }));
    if (gone.length > 0) await supabase.from(PUSH_TABLE).delete().in('id', gone);
    return sent;
  } catch (e) {
    console.warn('[push]', e instanceof Error ? e.message : e);
    return 0;
  }
}

/** 새 작업의뢰서를 알릴 사람 — 생산관리부 · 생산부의 일하는 계정 (메뉴 숫자 '작업의뢰서' 와 같은 사람들) */
export async function productionUserIds(supabase: SupabaseClient): Promise<string[]> {
  const { data } = await supabase.from('dgflow_users')
    .select('id, role, permissions, department').eq('status', 'active').eq('is_active', true);
  return (data ?? [])
    .filter(u => u.role !== 'master' && deptOf(u.department as string | null) === 'production' && hasPermission(u, 'production:input'))
    .map(u => u.id as string);
}
