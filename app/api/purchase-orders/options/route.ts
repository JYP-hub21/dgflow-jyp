import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth/get-user';
import { hasAnyPermission } from '@/lib/auth/role-guard';
import { createServiceRoleClient } from '@/lib/supabase/server';
import { listPurchaseOrders } from '@/lib/purchase-order/server';

/**
 * GET → { options }  작업의뢰서 등록의 "어느 발주서에서 나온 건가요?" 에 띄울 발주 건 — 취소한 것만 빼고, 최근 것부터.
 * **완료된 건도 띄운다** (2026-12-02 사용자 "그 발주서에서 여러 작업의뢰서 나올 건데 그것들 잇는 건 어떻게"): 발주서 하나에서 작업의뢰서가
 * 여러 장 나오는데, 먼저 붙인 의뢰서를 다 만들면 발주 건이 '완료' 가 되어 목록에서 사라져 다음 의뢰서를 붙일 수 없었다.
 * 완료는 "지금 붙은 의뢰서를 다 만들었다" 일 뿐이다 — 새 의뢰서를 붙이면 다시 '생산 중' 으로 돌아간다. 완료된 건은 최근 180일 것만.
 * 현장명이 닮은 것을 위로 올리는 일은 화면이 한다 (입력한 현장명을 알기 때문).
 */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!hasAnyPermission(user, ['work_order:create', 'order:process'])) {
    return NextResponse.json({ error: '권한이 없습니다.' }, { status: 403 });
  }
  const pos = await listPurchaseOrders(createServiceRoleClient(), { limit: 300 });
  const since = new Date(Date.now() - 180 * 86_400_000).toISOString();
  const options = pos
    .filter(p => p.derived !== 'cancelled' && (p.derived !== 'done' || p.created_at >= since))
    .map(p => ({
      done: p.derived === 'done',
      id: p.id, intake_number: p.intake_number, site_name: p.site_name, customer_name: p.customer_name,
      creator_name: p.creator_name, created_at: p.created_at, packages_total: p.packages_total, packages_linked: p.packages_linked,
    }));
  return NextResponse.json({ options });
}
