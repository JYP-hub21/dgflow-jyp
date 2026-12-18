import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth/get-user';
import { hasPermission } from '@/lib/auth/role-guard';
import { createServiceRoleClient } from '@/lib/supabase/server';
import { isIsoDate } from '@/lib/production/daily-report';
import { isMissingTable } from '@/lib/production/bokcheung-store';
import { fetchMesDailyTotals, toMesRow } from '@/lib/production/mes-db';
import { MES_COMMIT_ENABLED, MES_TABLE, mesLookupNumbers, mesOrderKey, resolveMesOrders, type MesGroup } from '@/lib/production/mes';
import {
  fullerRemark, logArea, matchMesItems, otherKey, planMesOrders, planOtherOrderMes, type MesOrderLog, type PlanItemRef,
} from '@/lib/production/mes-orders';

/** MES 가져오기가 넣은 생산 기록의 비고 — 손 입력과 가른다 */
const MES_LOG_REMARK = 'MES 바코드';
import { syncProducedQuantity } from '@/lib/production/produced-quantity';
import { syncWorkOrderStatus } from '@/lib/work-order/stage';
import { fetchAllIn } from '@/lib/supabase/fetch-all';

/** 한 번에 받는 양 — 의뢰번호 이만큼 · 줄 이만큼 */
const MAX_ORDER_NUMBERS = 80;
const MAX_ORDER_GROUPS = 8000;

/**
 * MES 생산실적 → 이미 올린 작업의뢰서에 생산 기록 · MES 실적 표 (lib/production/mes.ts · mes-db.ts · mes-orders.ts).
 *
 *   GET                                   → 지금 표에 들어 있는 MES 실적 (기간 · 장수 · 마지막 등록)
 *   POST { mode: 'check', numbers }       → 그 의뢰번호 가운데 붙일 작업의뢰서가 있는 것 (올리기 전 미리보기)
 *        의뢰번호는 MES 에 적힌 그대로(mesOrderKey) — '2026-0388' 은 그 번호의 의뢰서가 먼저, 없으면 '26-0388' 의뢰서(resolveMesOrders, 2026-12-18)
 *   POST { mode: 'clear', from, to }      → 그 기간 MES 실적을 지운다
 *   POST { mode: 'orders', file, from, to, groups } → 의뢰번호 단위로 나눠 보낸다.
 *        1) 작업의뢰서(작업계획서)가 있는 의뢰번호만 — 가로 · 세로가 같은 품목에 생산 기록을 붙인다(attachToOrders).
 *           작업의뢰서는 만들지 않는다(2026-12-14 김태윤 이사님: 계획과 실적은 따로 올린다).
 *        2) 기간(from–to) 안의 줄을 MES 실적 표에 덮어쓴다 — 생산일지의 MES 줄. 의뢰서가 없는 번호도 여기에는 남는다.
 * 생산 입력 권한이 있어야 한다.
 */
async function guard() {
  const user = await getCurrentUser();
  if (!user) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) };
  if (!hasPermission(user, 'production:input')) {
    return { error: NextResponse.json({ error: '생산 실적을 입력할 권한이 없습니다.' }, { status: 403 }) };
  }
  return { user };
}

export async function GET() {
  const g = await guard();
  if ('error' in g) return g.error;
  const supabase = createServiceRoleClient();
  try {
    const days = await fetchMesDailyTotals(supabase, '2000-01-01', '2999-12-31');
    const { data: last, error } = await supabase.from(MES_TABLE).select('imported_at, source_file')
      .order('imported_at', { ascending: false }).limit(1);
    if (error && !isMissingTable(error)) throw new Error(error.message);
    return NextResponse.json({
      days: days.length,
      from: days[0]?.date ?? null,
      to: days[days.length - 1]?.date ?? null,
      quantity: days.reduce((s, d) => s + d.quantity, 0),
      lastImport: last?.[0] ?? null,
      table: !error,
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'MES 실적을 읽지 못했습니다.' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const g = await guard();
  if ('error' in g) return g.error;
  const body = await request.json().catch(() => null);
  const supabase = createServiceRoleClient();

  if (body?.mode === 'clear') {
    const { from, to } = body;
    if (!isIsoDate(from) || !isIsoDate(to) || from > to) return NextResponse.json({ error: '기간이 올바르지 않습니다.' }, { status: 400 });
    const { error, count } = await supabase.from(MES_TABLE).delete({ count: 'exact' }).gte('production_date', from).lte('production_date', to);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ deleted: count ?? 0 });
  }

  // 올리기 전에 — 파일의 의뢰번호 가운데 작업의뢰서가 있는 것 (계획을 먼저 올렸는지 화면에 보인다)
  if (body?.mode === 'check') {
    const keys = [...new Set((Array.isArray(body.numbers) ? body.numbers : []).map((n: unknown) => mesOrderKey(n)).filter(Boolean) as string[])];
    if (keys.length > 20_000) return NextResponse.json({ error: '의뢰번호가 너무 많습니다.' }, { status: 400 });
    const numbers = mesLookupNumbers(keys);
    try {
      const existing = new Set<string>();
      const chunks = [];
      for (let i = 0; i < numbers.length; i += 300) chunks.push(numbers.slice(i, i + 300));
      for (let i = 0; i < chunks.length; i += 6) {
        const res = await Promise.all(chunks.slice(i, i + 6).map(c => supabase.from('dgflow_work_orders').select('work_order_number').in('work_order_number', c)));
        for (const { data, error } of res) {
          if (error) throw new Error(error.message);
          for (const r of data ?? []) existing.add(r.work_order_number as string);
        }
      }
      // 화면은 MES 에 적힌 번호로 묻는다 — 붙일 의뢰서가 있는 MES 번호를 돌려준다
      return NextResponse.json({ found: [...resolveMesOrders(keys, existing).keys()] });
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : '작업의뢰서를 확인하지 못했습니다.' }, { status: 500 });
    }
  }

  if (body?.mode === 'orders') {
    if (!MES_COMMIT_ENABLED) return NextResponse.json({ error: '시험 단계라 아직 등록하지 않습니다.' }, { status: 403 });
    const groups = parseGroups(body.groups, MAX_ORDER_GROUPS);
    if (typeof groups === 'string') return NextResponse.json({ error: groups }, { status: 400 });
    if (new Set(groups.map(x => x.wo)).size > MAX_ORDER_NUMBERS) {
      return NextResponse.json({ error: `한 번에 의뢰번호 ${MAX_ORDER_NUMBERS}건까지 보낼 수 있습니다.` }, { status: 400 });
    }
    // 기간이 없으면 받은 줄 전부를 표에 쓴다
    const from = isIsoDate(body.from) ? body.from as string : '0000-01-01';
    const to = isIsoDate(body.to) ? body.to as string : '9999-12-31';
    const file = String(body.file ?? '').trim().slice(0, 200) || null;
    try {
      const made = await attachToOrders(supabase, groups, g.user.id);
      const saved = await saveSeen(supabase, groups.filter(x => x.date >= from && x.date <= to), g.user.id, file);
      return NextResponse.json({ ...made, ...saved });
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : '생산 실적을 붙이지 못했습니다.' }, { status: 500 });
    }
  }

  // 예전 화면은 MES 실적 표부터 썼다('commit'). 표가 "지난번에 올린 내용" 이 된 뒤로는 그 순서면 새 생산을 놓친다 — 새 화면으로 다시 올리게 한다
  if (body?.mode === 'commit') {
    return NextResponse.json({ error: '화면이 예전 것입니다. 새로 고침(F5)한 뒤 다시 올려 주세요.' }, { status: 409 });
  }
  return NextResponse.json({ error: '요청을 알아보지 못했습니다.' }, { status: 400 });
}

const SEEN_KEY = 'production_date,line_number,shift,work_order_number,item_no';

/** MES 실적 표에 덮어쓴다 — 생산일지의 MES 줄이자, 다음에 다시 올릴 때 견줄 "지난번에 올린 내용" */
async function saveSeen(supabase: Db, groups: MesGroup[], userId: string, file: string | null) {
  const now = new Date().toISOString();
  const rows = groups.map(x => ({ ...toMesRow(x), source_file: file, imported_by: userId, imported_at: now }));
  for (let i = 0; i < rows.length; i += 1000) {
    const { error } = await supabase.from(MES_TABLE).upsert(rows.slice(i, i + 1000), { onConflict: SEEN_KEY });
    if (error) throw new Error(isMissingTable(error) ? 'MES 실적 표가 아직 없습니다. 관리자에게 알려 주세요.' : error.message);
  }
  return { saved: rows.length, quantity: rows.reduce((s, r) => s + r.quantity, 0) };
}

/** 화면이 보낸 묶음을 다시 확인한다 — 틀리면 까닭 글 */
function parseGroups(input: unknown, max: number): MesGroup[] | string {
  const raw = Array.isArray(input) ? (input as Partial<MesGroup>[]) : [];
  if (raw.length === 0 || raw.length > max) return `한 번에 ${max}줄까지 보낼 수 있습니다.`;
  const str = (v: unknown, n: number) => String(v ?? '').trim().slice(0, n);
  const out: MesGroup[] = [];
  for (const x of raw) {
    const wo = mesOrderKey(x?.wo);
    const ok = wo && Number.isInteger(x.no) && x.no! > 0 && x.no! < 100_000 && typeof x.date === 'string' && isIsoDate(x.date)
      && Number.isInteger(x.line) && x.line! >= 1 && x.line! <= 99 && (x.shift === 'day' || x.shift === 'night')
      && Number.isInteger(x.scanned) && x.scanned! >= 0 && Number.isInteger(x.filled) && x.filled! >= 0
      && x.scanned! + x.filled! > 0 && x.scanned! + x.filled! <= 100_000
      && Number.isFinite(Number(x.width ?? 0)) && Number.isFinite(Number(x.height ?? 0));
    if (!ok) return '보낸 실적 중 형식이 맞지 않는 줄이 있습니다.';
    out.push({
      wo: wo!, no: x.no!, date: x.date!, line: x.line!, shift: x.shift!, scanned: x.scanned!, filled: x.filled!,
      width: Math.round(Number(x.width) || 0), height: Math.round(Number(x.height) || 0),
      product: str(x.product, 200), customer: str(x.customer, 200), site: str(x.site, 300), remark: str(x.remark, 300),
    });
  }
  return out;
}

type Db = ReturnType<typeof createServiceRoleClient>;

/** 계획에 없는 의뢰번호 · 규격이 맞는 품목이 없는 MES 품목 — 화면이 목록으로 보여 준다 */
interface Missing { wo: string; no?: number; width?: number; height?: number; quantity: number }

/**
 * MES 생산실적 → 이미 올린 작업의뢰서(작업계획서)에 생산 기록만 붙인다 (2026-12-14 김태윤 이사님).
 *
 * 예전에는 없는 의뢰번호면 작업의뢰서를 새로 만들었다(11/15). 그 뒤에 작업계획서를 올리면 같은 의뢰서를 번호로 합치다가
 * MES 번호와 ERP 번호가 다른 의뢰서에서 실적이 다른 유리에 붙어 "계획과 실적이 2중으로 잡혔다".
 * 이사님 순서: 계획(작업의뢰서)을 먼저 따로 올리고, 실적은 따로 올린다. 그래서 이제
 *  - 의뢰서가 없는 의뢰번호는 **만들지 않고 건너뛴다**(missingOrders) — MES 실적 표에는 남아 생산일지에는 보인다.
 *  - 품목은 번호가 아니라 **가로 · 세로**로 짝짓는다(matchMesItems). 맞는 품목이 없으면 붙이지 않는다(missingItems).
 *  - 손으로 넣은 생산이 있는 품목은 그대로, 없는 품목만 의뢰 수량까지(planOtherOrderMes) — 같은 날 · 호기 · 주야간 기록은 건너뛰어
 *    같은 파일을 다시 올려도 두 번 세지 않는다.
 *  - 의뢰번호는 MES 에 적힌 그대로 찾는다(2026-12-18). '2026-0388' 은 '2026-0388' 의뢰서(MES 생산계획으로 올린 것)가 먼저,
 *    없으면 '26-0388' 의뢰서(ERP 목록 · PDF 로 올린 것)에 붙는다(resolveMesOrders). 두 MES 번호가 한 의뢰서에 붙으면 품목별로 모아 한 번에 본다.
 *  - 계획 품목 비고가 실적 비고의 잘린 앞부분이면 실적의 전체 비고로 채운다(fullerRemark, 2026-12-18 이사님 "계획 비고는 일부만 잘려 있다").
 */
async function attachToOrders(supabase: Db, groups: MesGroup[], userId: string) {
  const plans = planMesOrders(groups);
  const { data: found, error } = await supabase.from('dgflow_work_orders').select('id, work_order_number, status')
    .in('work_order_number', mesLookupNumbers(plans.map(p => p.work_order_number)));
  if (error) throw new Error(error.message);
  const idOfNumber = new Map((found ?? []).map(r => [r.work_order_number as string, r.id as string]));
  // MES 번호(적힌 그대로) → 붙일 작업의뢰서 id
  const target = resolveMesOrders(plans.map(p => p.work_order_number), new Set(idOfNumber.keys()));
  const orderId = new Map([...target].map(([key, number]) => [key, idOfNumber.get(number)!]));
  // '완료로 보관' 한 지난 의뢰서 — 생산 기록은 붙이되 상태는 그대로 둔다(진행 중으로 되살아나 납품 대기에 쌓이지 않게)
  const archived = new Set((found ?? []).filter(r => r.status === 'completed').map(r => r.id as string));

  const missingOrders: Missing[] = plans.filter(p => !orderId.has(p.work_order_number))
    .map(p => ({ wo: p.work_order_number, quantity: p.items.reduce((t, it) => t + it.quantity, 0) }));
  const old = plans.filter(p => orderId.has(p.work_order_number));
  const missingItems: Missing[] = [];
  let logsInserted = 0, manualKept = 0, cappedQty = 0, attachedQty = 0;
  if (old.length === 0) return { orders: 0, logs: 0, attachedQty, missingOrders, missingItems, manualKept, cappedQty, remarksFilled: 0 };

  type DbItem = PlanItemRef & { work_order_id: string; quantity: number; produced_quantity: number | null; area_m2: number | string | null };
  type DbLog = { work_order_item_id: string; production_date: string; line_number: number | null; shift: string | null; quantity_completed: number; remark: string | null };
  const woIds = [...new Set(old.map(p => orderId.get(p.work_order_number)!))];
  const dbItems = await fetchAllIn<DbItem>(
    woIds, (chunk, a, b) => supabase.from('dgflow_work_order_items')
      .select('id, work_order_id, item_no, product_name, width_mm, height_mm, remark, quantity, produced_quantity, area_m2')
      .in('work_order_id', chunk).order('sort_order').order('id').range(a, b));
  const dbLogs = dbItems.length === 0 ? [] : await fetchAllIn<DbLog>(
    dbItems.map(i => i.id), (chunk, a, b) => supabase.from('dgflow_production_logs')
      .select('work_order_item_id, production_date, line_number, shift, quantity_completed, remark')
      .in('work_order_item_id', chunk).order('id').range(a, b));
  const logsOfItem = new Map<string, DbLog[]>();
  for (const l of dbLogs) {
    const list = logsOfItem.get(l.work_order_item_id);
    if (list) list.push(l); else logsOfItem.set(l.work_order_item_id, [l]);
  }

  // 한 품목에 MES NO 가 둘 붙을 수도 있다(같은 의뢰서 안, 또는 두 MES 번호가 한 의뢰서에) — 품목별로 모아 한 번에 본다
  const linesOf = new Map<string, MesOrderLog[]>();
  const remarkOf = new Map<string, string>();
  for (const p of old) {
    const woId = orderId.get(p.work_order_number)!;
    const mine = dbItems.filter(i => i.work_order_id === woId);
    const { match, unmatched } = matchMesItems(mine, p.items);
    for (const no of unmatched) {
      const it = p.items.find(x => x.no === no)!;
      missingItems.push({ wo: p.work_order_number, no, width: it.width_mm, height: it.height_mm, quantity: it.quantity });
    }
    for (const l of p.logs) {
      const it = match.get(l.no);
      if (!it) continue;
      const list = linesOf.get(it.id);
      if (list) list.push(l); else linesOf.set(it.id, [l]);
    }
    // 잘린 계획 비고 → 실적의 전체 비고 (넓히기만 — fullerRemark). 한 품목에 둘이 붙으면 더 긴 것
    for (const m of p.items) {
      const it = match.get(m.no);
      const full = it ? fullerRemark(it.remark, m.remark) : null;
      if (it && full && full.length > (remarkOf.get(it.id) ?? '').length) remarkOf.set(it.id, full.slice(0, 300));
    }
  }

  const itemById = new Map(dbItems.map(i => [i.id, i]));
  const touchedItems = new Set<string>();
  const touchedOrders = new Set<string>();
  const rows = [];
  for (const [itemId, lines] of linesOf) {
    const it = itemById.get(itemId)!;
    const logs = logsOfItem.get(itemId) ?? [];
    const r = planOtherOrderMes({
      quantity: it.quantity,
      produced: it.produced_quantity ?? 0,
      mesQty: logs.filter(l => l.remark === MES_LOG_REMARK).reduce((t, l) => t + l.quantity_completed, 0),
      have: new Set(logs.map(l => otherKey({ date: l.production_date, line: l.line_number ?? 1, shift: l.shift === 'night' ? 'night' : 'day' }))),
    }, lines);
    if (r.manual) manualKept++;
    cappedQty += r.capped;
    for (const l of r.add) {
      rows.push({
        work_order_id: it.work_order_id, work_order_item_id: itemId, production_date: l.date, log_type: 'partial',
        quantity_completed: l.quantity, area_m2: logArea({ ...it, area_m2: Number(it.area_m2) || 0 }, l.quantity),
        shift: l.shift, line_number: l.line, remark: MES_LOG_REMARK, created_by: userId,
      });
      attachedQty += l.quantity;
      touchedItems.add(itemId);
      touchedOrders.add(it.work_order_id);
    }
  }
  for (let i = 0; i < rows.length; i += 1000) {
    const { error: logError } = await supabase.from('dgflow_production_logs').insert(rows.slice(i, i + 1000));
    if (logError) throw new Error(logError.message);
  }
  logsInserted = rows.length;
  // 생산 수량 = 기록의 합, 의뢰서 상태도 기록에서 — 여러 건을 한꺼번에
  const items = [...touchedItems];
  for (let i = 0; i < items.length; i += 10) await Promise.all(items.slice(i, i + 10).map(id => syncProducedQuantity(supabase, id)));
  const orders = [...touchedOrders].filter(id => !archived.has(id));
  for (let i = 0; i < orders.length; i += 10) await Promise.all(orders.slice(i, i + 10).map(id => syncWorkOrderStatus(supabase, id)));
  const remarks = [...remarkOf];
  for (let i = 0; i < remarks.length; i += 10) {
    const res = await Promise.all(remarks.slice(i, i + 10).map(([id, remark]) => supabase.from('dgflow_work_order_items').update({ remark }).eq('id', id)));
    for (const { error: remarkError } of res) if (remarkError) throw new Error(remarkError.message);
  }
  return { orders: old.length, logs: logsInserted, attachedQty, missingOrders, missingItems, manualKept, cappedQty, remarksFilled: remarks.length };
}
