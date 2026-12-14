import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth/get-user';
import { aiKeyState, AI_KEY_NOTICE } from '@/lib/ai/key-status';

/** DG 프리즘을 지금 쓸 수 있는지 — 화면이 열릴 때 한 번 묻는다 (키 값은 절대 돌려주지 않는다) */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const state = await aiKeyState();
  return NextResponse.json({ available: state === 'ok', notice: state === 'ok' ? null : AI_KEY_NOTICE });
}
