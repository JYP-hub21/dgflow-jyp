import { createServiceRoleClient } from '@/lib/supabase/server';
import { getCurrentUser } from '@/lib/auth/get-user';
import { hasPermission } from '@/lib/auth/role-guard';
import { PO_BUCKET } from '@/lib/purchase-order/chunks';
import { isManualPackage } from '@/lib/purchase-order/manual';
import { logEvent } from '@/lib/purchase-order/server';
import { NextRequest, NextResponse } from 'next/server';

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

interface FileMeta { id: string; kind: 'erp' | 'spec'; file_name: string; mime_type?: string; size_bytes: number; chunk_count: number }
interface PackageIn { label: string; rows: { location: string; width_mm: number; height_mm: number; quantity: number }[] }

/**
 * ERP 변환 결과를 발주 건에 저장한다 — 만든 ERP 업로드 엑셀 · 규격정리 파일과, 포장(시트)별 행.
 *
 * 포장 행은 나중에 돌아올 작업의뢰서와 짝을 맞추고 대조하는 기준이다.
 * 같은 차수 시트를 다시 저장하면 그 차수의 포장을 갈아 끼운다. 다만 이미 작업의뢰서가
 * 붙은 포장이 있으면 막는다 — 기준이 바뀌면 그 대조 결과가 거짓이 된다.
 */
export async function POST(request: NextRequest, ctx: RouteContext<'/api/purchase-orders/[id]/erp'>) {
  const user = await getCurrentUser();
  if (!user) return bad('Unauthorized', 401);
  if (!hasPermission(user, 'order:process') || !hasPermission(user, 'erp:generate')) {
    return bad('발주서를 처리할 권한이 없습니다.', 403);
  }

  const { id } = await ctx.params;
  const body = await request.json();
  const sheetName = String(body.sheet_name ?? '');
  const files = (Array.isArray(body.files) ? body.files : []) as FileMeta[];
  const packages = (Array.isArray(body.packages) ? body.packages : []) as PackageIn[];
  if (packages.length === 0) return bad('저장할 포장이 없습니다.');

  const supabase = createServiceRoleClient();
  const { data: po } = await supabase.from('dgflow_purchase_orders').select('id, stage, checked_at, assignee_id').eq('id', id).maybeSingle();
  if (!po) return bad('발주 건을 찾을 수 없습니다.', 404);
  if (po.stage === 'cancelled') return bad('취소된 건입니다.');
  // ERP 작업도 지목된 담당자 본인만 (2026-11-12 사용자 "담당자 지정했는데 내가 처리할 수 있게 만들지 마")
  if (user.role !== 'master' && po.assignee_id && po.assignee_id !== user.id) return bad('지목된 담당자만 이 발주서를 처리할 수 있습니다.', 403);

  const { data: old } = await supabase
    .from('dgflow_purchase_order_packages').select('id, work_order_id').eq('purchase_order_id', id).eq('sheet_name', sheetName);
  if ((old ?? []).some(p => p.work_order_id)) {
    return bad(`"${sheetName || '이 차수'}" 에는 이미 작업의뢰서가 연결된 포장이 있어 다시 저장할 수 없습니다. 연결을 먼저 해제하세요.`, 409);
  }

  for (const f of files) {
    const { data: objs } = await supabase.storage.from(PO_BUCKET).list(`${id}/${f.id}`, { limit: 1000 });
    if ((objs?.length ?? 0) < f.chunk_count) return bad(`${f.file_name} 이(가) 다 올라가지 않았습니다.`);
  }

  // 같은 차수의 예전 ERP · 규격정리 파일은 지운다 — 어느 것이 최신인지 헷갈리지 않게
  const { data: oldFiles } = await supabase
    .from('dgflow_purchase_order_files').select('id, storage_prefix, chunk_count')
    .eq('purchase_order_id', id).eq('sheet_name', sheetName).in('kind', ['erp', 'spec']);
  // 새 것을 먼저 넣고, 다 들어간 뒤에 예전 것을 지운다 — 예전에는 지우기부터 해서 새 포장 넣기가 실패하면
  // 그 차수의 포장과 파일이 모두 사라진 채 500 이 났다 (2026-11-10 전체 점검)
  if (files.length) {
    const { error } = await supabase.from('dgflow_purchase_order_files').insert(files.map(f => ({
      id: f.id,
      purchase_order_id: id,
      kind: f.kind === 'spec' ? 'spec' : 'erp',
      file_name: f.file_name,
      mime_type: f.mime_type ?? '',
      size_bytes: f.size_bytes,
      storage_prefix: `${id}/${f.id}`,
      chunk_count: f.chunk_count,
      sheet_name: sheetName,
      uploaded_by: user.id,
    })));
    if (error) return bad(error.message, 500);
  }

  const { error: pkgError } = await supabase.from('dgflow_purchase_order_packages').insert(packages.map((p, i) => {
    const rows = (p.rows ?? []).map(r => ({
      location: String(r.location ?? ''),
      width_mm: Number(r.width_mm) || 0,
      height_mm: Number(r.height_mm) || 0,
      quantity: Number(r.quantity) || 0,
    }));
    return {
      purchase_order_id: id,
      sheet_name: sheetName,
      seq: i + 1,
      label: String(p.label || `포장 ${i + 1}`),
      rows,
      total_quantity: rows.reduce((n, r) => n + r.quantity, 0),
    };
  }));
  if (pkgError) {
    // 새 파일 줄만 되돌린다 — 예전 포장 · 파일은 그대로 남는다
    if (files.length) await supabase.from('dgflow_purchase_order_files').delete().in('id', files.map(f => f.id));
    return bad(pkgError.message, 500);
  }

  for (const f of oldFiles ?? []) {
    const paths = Array.from({ length: f.chunk_count }, (_, i) => `${f.storage_prefix}/${String(i).padStart(4, '0')}`);
    await supabase.storage.from(PO_BUCKET).remove(paths);
  }
  if (oldFiles?.length) await supabase.from('dgflow_purchase_order_files').delete().in('id', oldFiles.map(f => f.id));
  if (old?.length) await supabase.from('dgflow_purchase_order_packages').delete().in('id', old.map(p => p.id));

  const now = new Date().toISOString();
  // 담당자가 아닌 처리 담당이 확인 전에 바로 ERP 를 저장하면 단계는 'ERP 등록 대기' 로 넘어가는데 확인 시각이 비어
  // 목록에 계속 '미확인' 으로 보였다 — ERP 를 저장한 것이 곧 확인이므로 저장한 사람 · 시각으로 채운다
  // ('확인했어요' 버튼과 같은 처리 권한이다. 이미 확인된 건은 그대로 둔다) (2026-11-10 점검)
  const firstCheck = !po.checked_at;
  const { error: stageError } = await supabase.from('dgflow_purchase_orders').update({
    stage: 'erp_ready',
    erp_saved_at: now,
    updated_at: now,
    ...(firstCheck ? { checked_at: now, checked_by: user.id } : {}),
    ...(firstCheck && !po.assignee_id ? { assignee_id: user.id } : {}),
  }).eq('id', id);
  if (stageError) return bad(`포장은 저장했지만 단계를 변경하지 못했습니다: ${stageError.message}`, 500);
  if (firstCheck) await logEvent(supabase, id, user.id, 'checked');
  await logEvent(supabase, id, user.id, 'erp_saved', { sheet_name: sheetName, packages: packages.length });

  return NextResponse.json({ success: true });
}

/**
 * 잘못 저장한 ERP 포장 지우기 — ?package_id= (2026-11-16 점검 P9).
 *
 * 시트 이름을 바꿔 다시 저장하면 옛 포장이 남아 발주 건이 '작업의뢰서 수신 중' 에 머물렀는데 지울 길이 없었다.
 * 작업의뢰서가 붙은 포장은 지우지 않는다(먼저 연결을 해제한다). 그 차수의 포장이 하나도 안 남으면 그 차수의 ERP · 규격정리 파일도 지우고,
 * 발주 건에 ERP 포장이 하나도 안 남으면 단계를 '확인함' 으로 되돌린다. 지목된 담당자 본인 · 관리자만.
 */
export async function DELETE(request: NextRequest, ctx: RouteContext<'/api/purchase-orders/[id]/erp'>) {
  const user = await getCurrentUser();
  if (!user) return bad('Unauthorized', 401);
  if (!hasPermission(user, 'order:process') || !hasPermission(user, 'erp:generate')) {
    return bad('발주서를 처리할 권한이 없습니다.', 403);
  }
  const { id } = await ctx.params;
  const packageId = request.nextUrl.searchParams.get('package_id');
  if (!packageId) return bad('지울 포장을 지정하세요.');

  const supabase = createServiceRoleClient();
  const { data: po } = await supabase.from('dgflow_purchase_orders').select('id, stage, assignee_id').eq('id', id).maybeSingle();
  if (!po) return bad('발주 건을 찾을 수 없습니다.', 404);
  if (user.role !== 'master' && po.assignee_id && po.assignee_id !== user.id) return bad('지목된 담당자만 이 발주서를 처리할 수 있습니다.', 403);

  const { data: pkg } = await supabase.from('dgflow_purchase_order_packages')
    .select('id, sheet_name, label, work_order_id').eq('id', packageId).eq('purchase_order_id', id).maybeSingle();
  if (!pkg) return bad('포장을 찾을 수 없습니다.', 404);
  if (pkg.work_order_id) return bad('작업의뢰서가 연결된 포장입니다. 연결을 먼저 해제하세요.', 409);
  if (isManualPackage(pkg)) return bad('직접 연결한 작업의뢰서는 연결 해제로 지웁니다.');

  const { error } = await supabase.from('dgflow_purchase_order_packages').delete().eq('id', pkg.id);
  if (error) return bad(error.message, 500);

  const { data: rest } = await supabase.from('dgflow_purchase_order_packages').select('id, sheet_name').eq('purchase_order_id', id);
  const erpLeft = (rest ?? []).filter(p => !isManualPackage(p));
  // 그 차수의 포장이 다 없어졌으면 그 차수의 생성 파일도 함께 — 없는 포장의 ERP 엑셀을 내려받아 ERP 에 넣지 않게
  if (!erpLeft.some(p => p.sheet_name === pkg.sheet_name)) {
    const { data: files } = await supabase.from('dgflow_purchase_order_files').select('id, storage_prefix, chunk_count')
      .eq('purchase_order_id', id).eq('sheet_name', pkg.sheet_name).in('kind', ['erp', 'spec']);
    for (const f of files ?? []) {
      const paths = Array.from({ length: f.chunk_count }, (_, i) => `${f.storage_prefix}/${String(i).padStart(4, '0')}`);
      await supabase.storage.from(PO_BUCKET).remove(paths);
    }
    if (files?.length) await supabase.from('dgflow_purchase_order_files').delete().in('id', files.map(f => f.id));
  }
  if (erpLeft.length === 0 && po.stage === 'erp_ready') {
    await supabase.from('dgflow_purchase_orders')
      .update({ stage: 'checked', erp_saved_at: null, updated_at: new Date().toISOString() }).eq('id', id).eq('stage', 'erp_ready');
  }
  await logEvent(supabase, id, user.id, 'package_removed', { package: pkg.label, sheet_name: pkg.sheet_name });
  return NextResponse.json({ success: true });
}
