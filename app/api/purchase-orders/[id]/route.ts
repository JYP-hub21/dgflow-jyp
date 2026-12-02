import { createServiceRoleClient } from '@/lib/supabase/server';
import { getCurrentUser } from '@/lib/auth/get-user';
import { hasAnyPermission, ORDER_ANY } from '@/lib/auth/role-guard';
import { canProcess, logEvent } from '@/lib/purchase-order/server';
import { after, NextRequest, NextResponse } from 'next/server';
import { sendPush } from '@/lib/push/server';

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

/**
 * 작업의뢰서 등록 화면이 "어느 발주 건의 어느 포장" 을 채우는지 보여 줄 때 쓴다.
 * 작업의뢰서 등록 권한만 있는 사람도 볼 수 있게 접수번호 · 현장 · 포장 이름만 준다.
 */
export async function GET(_request: NextRequest, ctx: RouteContext<'/api/purchase-orders/[id]'>) {
  const user = await getCurrentUser();
  if (!user) return bad('Unauthorized', 401);
  if (!hasAnyPermission(user, [...ORDER_ANY, 'work_order:create'])) return bad('권한이 없습니다.', 403);

  const { id } = await ctx.params;
  const supabase = createServiceRoleClient();
  const { data: po } = await supabase
    .from('dgflow_purchase_orders').select('id, intake_number, customer_name, site_name, due_date').eq('id', id).maybeSingle();
  if (!po) return bad('발주 건을 찾을 수 없습니다.', 404);
  const { data: packages } = await supabase
    .from('dgflow_purchase_order_packages')
    .select('id, label, sheet_name, total_quantity, work_order_id')
    .eq('purchase_order_id', id).order('sheet_name').order('seq');
  return NextResponse.json({ data: { ...po, packages: packages ?? [] } });
}

/**
 * 발주 건 고치기 — 담당자 바꾸기(assignee_id) · 취소(cancel) · 내용 고치기.
 *
 * 담당자를 바꾸면 새 담당자는 아직 안 본 것이므로 "확인 전" 으로 되돌린다.
 * 단 처리 담당자가 "내가 맡기" 로 자기를 지목하면 이미 보고 있는 것이니 바로 확인으로 친다.
 */
export async function PATCH(request: NextRequest, ctx: RouteContext<'/api/purchase-orders/[id]'>) {
  const user = await getCurrentUser();
  if (!user) return bad('Unauthorized', 401);

  const { id } = await ctx.params;
  const body = await request.json();
  const supabase = createServiceRoleClient();

  const { data: po } = await supabase
    .from('dgflow_purchase_orders').select('id, created_by, assignee_id, stage').eq('id', id).maybeSingle();
  if (!po) return bad('발주 건을 찾을 수 없습니다.', 404);

  const isCreator = po.created_by === user.id;
  const processor = canProcess(user);
  if (!isCreator && !processor) return bad('이 발주 건을 수정할 권한이 없습니다.', 403);

  const now = new Date().toISOString();
  const update: Record<string, unknown> = {};

  if (body.cancel === true) {
    if (!isCreator && user.role !== 'master') return bad('취소는 등록자 또는 마스터만 할 수 있습니다.', 403);
    const { count } = await supabase.from('dgflow_purchase_order_packages')
      .select('id', { count: 'exact', head: true }).eq('purchase_order_id', id).not('work_order_id', 'is', null);
    if (count) return bad('작업의뢰서가 연결된 건은 취소할 수 없습니다. 연결을 먼저 해제하세요.');
    update.stage = 'cancelled';
    await logEvent(supabase, id, user.id, 'cancelled', { reason: body.reason?.trim() || null });
  }

  // 확인 — 파일을 내려받지 않아도 담당 부서가 눌러서 (2026-11-02: 시연 · 수기 정리일 때 큰 파일을 받을 이유가 없다)
  if (body.check === true) {
    // 확인은 지목된 담당자 본인만 — 올린 사람이나 다른 사람이 대신 확인하지 않는다 (2026-11-12 사용자)
    // 관리자는 대신 확인할 수 있다 (2026-11-12 "관리자는 다 되어야지")
    if (user.role !== 'master' && (po.assignee_id ? po.assignee_id !== user.id : !processor)) return bad('지목된 담당자만 확인할 수 있습니다.', 403);
    if (po.stage === 'submitted') {
      update.stage = 'checked';
      update.checked_at = now;
      update.checked_by = user.id;
      if (!po.assignee_id) update.assignee_id = user.id;
      await logEvent(supabase, id, user.id, 'checked');
    }
  }

  if (body.assignee_id !== undefined && body.assignee_id !== po.assignee_id) {
    if (po.stage === 'cancelled') return bad('취소된 건입니다.');
    const { data: next } = await supabase
      .from('dgflow_users').select('id, name, role, permissions, department, status, is_active').eq('id', body.assignee_id).maybeSingle();
    if (!next || next.status !== 'active' || !next.is_active || !canProcess(next)) {
      return bad('발주서를 처리할 수 있는 사람만 담당자로 고를 수 있습니다.');
    }
    update.assignee_id = next.id;
    if (po.stage === 'submitted' || po.stage === 'checked') {
      const self = next.id === user.id;
      update.stage = self ? 'checked' : 'submitted';
      update.checked_at = self ? now : null;
      update.checked_by = self ? user.id : null;
    }
    await logEvent(supabase, id, user.id, 'assigned', { from: po.assignee_id, to: next.id, to_name: next.name });
    // 새 담당자에게 알림 — 자기가 맡은 경우는 빼고, 응답을 보낸 뒤에
    if (next.id !== user.id) {
      after(async () => {
        const { data: row } = await supabase.from('dgflow_purchase_orders').select('intake_number, site_name, customer_name').eq('id', id).maybeSingle();
        await sendPush(supabase, [next.id as string], {
          title: '발주서 담당자로 지정되었습니다',
          body: [row?.intake_number, row?.site_name || row?.customer_name].filter(Boolean).join(' · '),
          url: `/purchase-orders/${id}`, tag: `po-${id}`,
        });
      });
    }
  }

  // '작업의뢰서 등록 끝' / 다시 열기 (lib/purchase-order/stage.ts) — 발주서를 처리하는 사람(지목된 담당자 · 관리자)이 누른다.
  // 표를 늘리지 않고 이력에 남긴다 — 가장 늦은 이력이 지금 상태다
  if (typeof body.work_orders_closed === 'boolean') {
    if (!processor || (user.role !== 'master' && po.assignee_id && po.assignee_id !== user.id)) {
      return bad('지목된 담당자만 작업의뢰서 등록을 마감할 수 있습니다.', 403);
    }
    if (po.stage === 'cancelled') return bad('취소된 건입니다.');
    if (body.work_orders_closed) {
      const { count } = await supabase.from('dgflow_purchase_order_packages')
        .select('id', { count: 'exact', head: false }).eq('purchase_order_id', id).not('work_order_id', 'is', null);
      if (!count) return bad('연결된 작업의뢰서가 없습니다. 작업의뢰서를 먼저 등록하세요.');
    }
    await logEvent(supabase, id, user.id, body.work_orders_closed ? 'wo_closed' : 'wo_reopened');
    update.updated_at = now;
  }

  const edits: Record<string, unknown> = {};
  for (const k of ['customer_name', 'site_name', 'memo'] as const) {
    if (typeof body[k] === 'string') edits[k] = body[k].trim() || null;
  }
  if ('due_date' in body) edits.due_date = body.due_date || null;
  if (Object.keys(edits).length > 0) {
    Object.assign(update, edits);
    await logEvent(supabase, id, user.id, 'edited', edits);
  }

  if (Object.keys(update).length === 0) return NextResponse.json({ success: true });
  const { error } = await supabase.from('dgflow_purchase_orders').update({ ...update, updated_at: now }).eq('id', id);
  if (error) return bad(error.message, 500);
  return NextResponse.json({ success: true });
}
