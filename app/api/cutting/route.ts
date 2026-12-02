import { createServerSupabaseClient, createServiceRoleClient } from '@/lib/supabase/server';
import { getCurrentUser } from '@/lib/auth/get-user';
import { hasPermission } from '@/lib/auth/role-guard';
import { NextRequest, NextResponse } from 'next/server';
import { kstToday } from '@/lib/kst-date';
import { isIsoDate } from '@/lib/production/daily-report';
import { isFutureDate } from '@/lib/production/work-date';

export async function POST(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!hasPermission(user, 'production:input')) {
    return NextResponse.json({ error: '생산 실적을 입력할 권한이 없습니다.' }, { status: 403 });
  }

  const { work_order_id, cutting_date, product_name, quantity, raw_glass_type, raw_width_mm, raw_height_mm, raw_quantity, shift, is_manual, remark } = await request.json();

  // 내용을 검사하지 않아 빈 요청에 DB 오류 문구가 그대로 나왔다 (2026-11-16 점검 P19)
  const posInt = (v: unknown) => Number.isInteger(v) && (v as number) > 0;
  const posNum = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v > 0;
  if (typeof work_order_id !== 'string' || !work_order_id) return NextResponse.json({ error: '작업의뢰서를 지정하세요.' }, { status: 400 });
  if (typeof product_name !== 'string' || !product_name.trim() || product_name.length > 200) return NextResponse.json({ error: '품명을 입력하세요.' }, { status: 400 });
  if (!posInt(quantity)) return NextResponse.json({ error: '절단 수량은 1 이상의 정수여야 합니다.' }, { status: 400 });
  if (raw_quantity != null && !posInt(raw_quantity)) return NextResponse.json({ error: '원판 사용량은 1 이상의 정수여야 합니다.' }, { status: 400 });
  if ((raw_width_mm != null && !posNum(raw_width_mm)) || (raw_height_mm != null && !posNum(raw_height_mm))) {
    return NextResponse.json({ error: '원판 규격이 올바르지 않습니다.' }, { status: 400 });
  }
  if (shift != null && shift !== 'day' && shift !== 'night') return NextResponse.json({ error: '주 · 야간을 다시 선택하세요.' }, { status: 400 });
  const today = kstToday();
  if (cutting_date != null && (!isIsoDate(cutting_date) || isFutureDate(cutting_date, today))) {
    return NextResponse.json({ error: '재단일자를 확인하세요. 오늘보다 뒤의 날짜는 입력할 수 없습니다.' }, { status: 400 });
  }

  const supabase = await createServerSupabaseClient();

  const area_m2 = raw_width_mm && raw_height_mm && raw_quantity
    ? Math.round(raw_width_mm * raw_height_mm * raw_quantity / 1_000_000 * 10000) / 10000
    : null;

  const { data, error } = await supabase
    .from('dgflow_cutting_logs')
    .insert({
      work_order_id,
      cutting_date: cutting_date || today, // 서버는 UTC — 오전 9시 전 입력이 어제로 들어갔다
      product_name: product_name.trim(),
      quantity,
      area_m2: null,
      raw_glass_type: raw_glass_type || null,
      raw_width_mm: raw_width_mm || null,
      raw_height_mm: raw_height_mm || null,
      raw_quantity: raw_quantity || null,
      raw_area_m2: area_m2,
      shift: shift || 'day',
      is_manual: is_manual || false,
      remark: typeof remark === 'string' && remark.trim() ? remark.trim().slice(0, 200) : null,
      created_by: user.id,
    })
    .select()
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ data }, { status: 201 });
}

/** 잘못 넣은 재단 기록 지우기 — ?id= (예전에는 고치거나 지울 길이 없었다, 2026-11-16 점검 P19) */
export async function DELETE(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!hasPermission(user, 'production:input')) {
    return NextResponse.json({ error: '생산 실적을 입력할 권한이 없습니다.' }, { status: 403 });
  }
  const id = request.nextUrl.searchParams.get('id');
  if (!id) return NextResponse.json({ error: '지울 기록을 지정하세요.' }, { status: 400 });
  const { data, error } = await createServiceRoleClient().from('dgflow_cutting_logs').delete().eq('id', id).select('id');
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data?.length) return NextResponse.json({ error: '기록을 찾을 수 없습니다.' }, { status: 404 });
  return NextResponse.json({ ok: true });
}
