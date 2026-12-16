import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth/get-user';
import { createServiceRoleClient } from '@/lib/supabase/server';
import { PUSH_TABLE, pushAvailable, pushPublicKey } from '@/lib/push/server';

/**
 * 폰 · PC 알림 구독 (lib/push/server.ts).
 *   GET     → { available, publicKey }  표와 서버 키가 있어 알림을 켤 수 있는지
 *   POST    { subscription }            이 기기를 내 계정에 잇는다 (같은 기기를 다른 계정으로 쓰면 그 계정으로 옮긴다)
 *   DELETE  { endpoint }                이 기기의 알림을 끈다
 * 로그인한 사람 누구나 자기 기기만.
 */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const available = await pushAvailable(createServiceRoleClient());
  return NextResponse.json({ available, publicKey: available ? pushPublicKey() : null });
}

export async function POST(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const body = await request.json().catch(() => null) as { subscription?: { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } } | null;
  const sub = body?.subscription;
  const endpoint = typeof sub?.endpoint === 'string' ? sub.endpoint : '';
  const p256dh = typeof sub?.keys?.p256dh === 'string' ? sub.keys.p256dh : '';
  const auth = typeof sub?.keys?.auth === 'string' ? sub.keys.auth : '';
  if (!/^https:\/\//.test(endpoint) || endpoint.length > 1000 || !p256dh || !auth || p256dh.length > 300 || auth.length > 100) { // gitleaks:allow — 비밀키가 아니라 브라우저 구독 정보의 길이 검사
    return NextResponse.json({ error: '알림 구독 정보가 올바르지 않습니다.' }, { status: 400 });
  }
  const supabase = createServiceRoleClient();
  if (!(await pushAvailable(supabase))) return NextResponse.json({ error: '알림 기능이 아직 켜져 있지 않습니다.' }, { status: 503 });
  const { error } = await supabase.from(PUSH_TABLE).upsert({
    user_id: user.id, endpoint, p256dh, auth,
    user_agent: (request.headers.get('user-agent') ?? '').slice(0, 300) || null,
  }, { onConflict: 'endpoint' });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true }, { status: 201 });
}

export async function DELETE(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const body = await request.json().catch(() => null) as { endpoint?: unknown } | null;
  if (typeof body?.endpoint !== 'string') return NextResponse.json({ error: '끌 기기를 지정하세요.' }, { status: 400 });
  const { error } = await createServiceRoleClient().from(PUSH_TABLE).delete().eq('endpoint', body.endpoint).eq('user_id', user.id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
