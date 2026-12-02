import { after, NextRequest, NextResponse } from 'next/server';
import { productionUserIds, sendPush } from '@/lib/push/server';
import { createServiceRoleClient } from '@/lib/supabase/server';
import { getCurrentUser } from '@/lib/auth/get-user';
import { hasPermission } from '@/lib/auth/role-guard';
import { kstToday } from '@/lib/kst-date';
import { validateSite } from '@/lib/work-order/site-server';
import { invalidItems } from '@/lib/work-order/revise';

/**
 * 사원이 화면에서 확인한 작업의뢰서를 저장한다.
 *
 * 주문(dgflow_orders)을 만들지 않는다. 이 작업의뢰서는 ERP 가 만든 것이고
 * 우리 쪽 주문과 1:1 로 이어진다는 보장이 없다. order_id 를 비워 두는 건
 * 마이그레이션 015 에서 열어 둔 길이다.
 *
 * 의뢰번호도 우리가 채번하지 않는다 — 문서에 찍힌 ERP 번호를 그대로 쓴다.
 * 현장에서 종이와 화면을 대조할 때 같은 번호여야 한다.
 */

interface Payload {
  work_order_number: string | null;
  customer_label: string | null;
  site_label: string | null;
  request_date: string | null;
  delivery_date: string | null;
  notes: string | null;
  /** 오창공장 · 외주 (lib/work-order/site.ts) — 없으면 오창공장 */
  production_site?: string;
  outsource_partner_id?: string | null;
  items: {
    /** 종이 작업의뢰서의 NO (lib/work-order/numbering.ts) */
    no?: number;
    product_name: string;
    width_mm: number;
    height_mm: number;
    quantity: number;
    area_m2: number | null;
    remark: string | null;
  }[];
}

export async function POST(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!hasPermission(user, 'work_order:create')) {
    return NextResponse.json({ error: '작업의뢰서 생성 권한이 없습니다.' }, { status: 403 });
  }

  const payload = (await request.json()) as Payload;

  if (!payload.work_order_number?.trim()) {
    return NextResponse.json({ error: '의뢰번호를 입력하세요.' }, { status: 400 });
  }
  const invalid = invalidItems(payload.items);
  if (invalid) return NextResponse.json({ error: invalid }, { status: 400 });

  const supabase = createServiceRoleClient();
  const workOrderNumber = payload.work_order_number.trim();
  const site = await validateSite(supabase, payload);
  if ('error' in site) return NextResponse.json({ error: site.error }, { status: 400 });

  // 같은 의뢰서를 두 번 올리는 일이 잦다. 번호로 막고 — 화면은 이 id 로 수정 확인 창을 연다 (2026-11-06)
  const { data: dup } = await supabase
    .from('dgflow_work_orders')
    .select('id')
    .eq('work_order_number', workOrderNumber)
    .maybeSingle();

  if (dup) {
    return NextResponse.json(
      { error: `의뢰번호 ${workOrderNumber} 는 이미 등록되어 있습니다.`, id: dup.id },
      { status: 409 }
    );
  }

  const { data: workOrder, error: woError } = await supabase
    .from('dgflow_work_orders')
    .insert({
      order_id: null,
      work_order_number: workOrderNumber,
      // 서버는 UTC 라 format(new Date()) 는 오전 9시 전에 어제가 된다 → 한국 날짜 (2026-11-10 점검)
      request_date: payload.request_date || kstToday(),
      delivery_date: payload.delivery_date || null,
      customer_label: payload.customer_label?.trim() || null,
      site_label: payload.site_label?.trim() || null,
      notes: payload.notes?.trim() || null,
      status: 'pending',
      production_site: site.production_site,
      outsource_partner_id: site.outsource_partner_id,
    })
    .select()
    .single();

  if (woError) return NextResponse.json({ error: woError.message }, { status: 500 });

  const { error: itemError } = await supabase.from('dgflow_work_order_items').insert(
    payload.items.map((item, idx) => ({
      work_order_id: workOrder.id,
      product_name: item.product_name.trim(),
      width_mm: item.width_mm,
      height_mm: item.height_mm,
      quantity: item.quantity,
      area_m2: item.area_m2,
      remark: item.remark?.trim() || null,
      sort_order: idx,
      // 번호는 종이 그대로 — 정렬을 어떻게 바꿔도 이 번호로 보인다
      item_no: Number.isInteger(item.no) && item.no! > 0 ? item.no : idx + 1,
    }))
  );

  if (itemError) {
    await supabase.from('dgflow_work_orders').delete().eq('id', workOrder.id);
    return NextResponse.json({ error: itemError.message }, { status: 500 });
  }

  // 생산관리부 · 생산부에 알림(오창공장에서 만드는 의뢰서만) — 메뉴의 '신규 N' 과 같은 일을 화면을 켜 두지 않아도. 응답을 보낸 뒤에 보낸다
  if (site.production_site !== 'outsource') {
    after(async () => {
      const ids = (await productionUserIds(supabase).catch(() => [])).filter(id => id !== user.id);
      const total = payload.items.reduce((s, i) => s + (Number(i.quantity) || 0), 0);
      await sendPush(supabase, ids, {
        title: '새 작업의뢰서가 등록되었습니다',
        body: [workOrderNumber, payload.site_label?.trim() || payload.customer_label?.trim(), `${total}조`, payload.delivery_date ? `납기 ${payload.delivery_date}` : ''].filter(Boolean).join(' · '),
        url: `/work-orders/${workOrder.id}`, tag: `wo-${workOrder.id}`,
      });
    });
  }

  return NextResponse.json({ data: workOrder }, { status: 201 });
}
