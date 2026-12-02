import type { SupabaseClient } from '@supabase/supabase-js';
import { hasPermission, type PermissionSubject } from '@/lib/auth/role-guard';
import { deptOf } from '@/lib/departments';
import { awaitingMore, deriveStage, stalledDays, type PoStage, type StoredStage } from './stage';
import { compareSizes, type CheckResult } from './match';
import { isManualPackage } from './manual';
import { SITE_SELECT, toWorkOrderSite, type WorkOrderSite } from '@/lib/work-order/site';
import { fetchAll, fetchAllIn } from '@/lib/supabase/fetch-all';

/** 서버 전용 — service role 클라이언트를 받아 발주 건을 읽고 쓴다 */

export type EventAction =
  | 'submitted' | 'downloaded' | 'viewed' | 'checked' | 'assigned' | 'erp_opened' | 'erp_saved'
  | 'linked' | 'unlinked' | 'cancelled' | 'edited' | 'purged' | 'package_removed' | 'wo_closed' | 'wo_reopened';

export async function logEvent(
  supabase: SupabaseClient, poId: string, userId: string | null, action: EventAction, detail: Record<string, unknown> = {},
) {
  await supabase.from('dgflow_purchase_order_events').insert({ purchase_order_id: poId, user_id: userId, action, detail });
}

/**
 * 작업의뢰서 품목이 바뀐 뒤 — 그 의뢰서가 붙은 포장의 대조 결과를 다시 계산한다.
 * 예전에는 연결할 때 한 번만 계산해, 틀린 의뢰서를 고쳐 다시 올려도 빨강 · 초록이 그대로였다 (2026-11-16 점검 P10).
 * 실패해도 던지지 않는다 — 품목 수정 자체는 이미 끝났다.
 */
export async function refreshPackageChecks(supabase: SupabaseClient, workOrderId: string): Promise<void> {
  try {
    const { data: pkgs } = await supabase.from('dgflow_purchase_order_packages')
      .select('id, sheet_name, rows').eq('work_order_id', workOrderId);
    const targets = (pkgs ?? []).filter(p => !isManualPackage(p));
    if (targets.length === 0) return;
    const items = await fetchAll<{ width_mm: number; height_mm: number; quantity: number; product_name: string | null }>((a, b) => supabase
      .from('dgflow_work_order_items').select('width_mm, height_mm, quantity, product_name').eq('work_order_id', workOrderId).order('id').range(a, b));
    for (const p of targets) {
      await supabase.from('dgflow_purchase_order_packages')
        .update({ check_result: compareSizes((p.rows ?? []) as { width_mm: number; height_mm: number; quantity: number }[], items) }).eq('id', p.id);
    }
  } catch (e) {
    console.warn('[refreshPackageChecks]', workOrderId, e instanceof Error ? e.message : e);
  }
}

/** 담당자로 지목받을 수 있는 사람 — 발주서 처리 권한이 있는 활성 사용자 */
export function canProcess(user: PermissionSubject): boolean {
  return hasPermission(user, 'order:process');
}

export async function listAssignees(supabase: SupabaseClient) {
  const { data } = await supabase
    .from('dgflow_users')
    .select('id, name, department, position, role, permissions')
    .eq('status', 'active')
    .eq('is_active', true)
    .order('name');
  const processors = (data ?? []).filter(u => canProcess(u));
  /*
    2026-11-12 부터 직원 모두가 업무 권한을 전부 가진다(WORK_PERMISSIONS) — 처리 권한만으로 고르면
    49명이 다 뜬다. 발주서를 받는 곳은 업무지원부이므로 업무지원부 사람 + 관리자(마스터)만 보이고,
    업무지원부 사람이 없을 때만 처리 권한이 있는 사람 전부를 보인다.
  */
  const support = processors.filter(u => deptOf(u.department as string | null) === 'support');
  return (support.length > 0 ? support : processors)
    .map(u => ({ id: u.id as string, name: u.name as string, department: u.department as string | null, position: u.position as string | null }));
}

/**
 * 발주서 등록 화면에서 미리 골라 둘 담당자 (2026-11-27 회의 "담당자는 기본으로 업무지원부 담당 사원으로 골라져 있고, 바꿀 필요가 있으면 바꾸게").
 * ① 환경변수 PO_DEFAULT_ASSIGNEE_ID(사용자 id — 이름은 저장소에 두지 않는다) ② 내가 지난번에 지목한 사람 ③ 지금까지 가장 많이 지목된 사람
 * ④ 고를 사람이 한 명뿐이면 그 사람. 목록(listAssignees)에 있는 사람만 고른다. 없으면 null — 사람이 직접 고른다.
 */
export async function defaultAssigneeId(supabase: SupabaseClient, assignees: { id: string }[], userId: string): Promise<string | null> {
  const allowed = new Set(assignees.map(a => a.id));
  if (allowed.size === 0) return null;
  const fixed = process.env.PO_DEFAULT_ASSIGNEE_ID;
  if (fixed && allowed.has(fixed)) return fixed;
  try {
    const { data: mine } = await supabase.from('dgflow_purchase_orders').select('assignee_id')
      .eq('created_by', userId).not('assignee_id', 'is', null).order('created_at', { ascending: false }).limit(1);
    const last = mine?.[0]?.assignee_id as string | undefined;
    if (last && allowed.has(last)) return last;
    const { data: recent } = await supabase.from('dgflow_purchase_orders').select('assignee_id')
      .not('assignee_id', 'is', null).order('created_at', { ascending: false }).limit(200);
    const counts = new Map<string, number>();
    for (const r of recent ?? []) {
      const id = r.assignee_id as string;
      if (allowed.has(id)) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    const top = [...counts].sort((a, b) => b[1] - a[1])[0];
    if (top) return top[0];
  } catch { /* 기본값은 편의일 뿐 — 못 읽으면 사람이 고른다 */ }
  return allowed.size === 1 ? [...allowed][0] : null;
}

/** 접수번호 P{YYMMDD}-{NN} — 한국 날짜 기준, 그날 들어온 순서 */
export async function nextIntakeNumber(supabase: SupabaseClient): Promise<string> {
  const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: '2-digit', month: '2-digit', day: '2-digit' })
    .format(new Date()).replace(/-/g, '');
  const prefix = `P${ymd}-`;
  const { data } = await supabase
    .from('dgflow_purchase_orders')
    .select('intake_number')
    .like('intake_number', `${prefix}%`)
    .order('intake_number', { ascending: false })
    .limit(1);
  const last = data?.[0]?.intake_number as string | undefined;
  const n = last ? Number(last.slice(prefix.length)) + 1 : 1;
  return `${prefix}${String(n).padStart(2, '0')}`;
}

export interface PoRow {
  id: string;
  intake_number: string;
  customer_name: string | null;
  site_name: string | null;
  due_date: string | null;
  memo: string | null;
  created_by: string;
  assignee_id: string | null;
  stage: StoredStage;
  checked_at: string | null;
  checked_by: string | null;
  erp_saved_at: string | null;
  created_at: string;
}

export interface PoPackage {
  id: string;
  sheet_name: string;
  seq: number;
  label: string;
  rows: { location: string; width_mm: number; height_mm: number; quantity: number }[];
  total_quantity: number;
  work_order_id: string | null;
  linked_at: string | null;
  check_result: CheckResult | null;
  /** 이어진 작업의뢰서 — 어디서 만드는지(오창 · 외주 업체)까지 */
  work_order: { id: string; work_order_number: string; total: number; produced: number; site: WorkOrderSite } | null;
}

export interface PoSummary extends PoRow {
  creator_name: string;
  assignee_name: string | null;
  derived: PoStage;
  packages_total: number;
  packages_linked: number;
  stalled_days: number | null;
  produced: number;
  total: number;
  /** 이어진 작업의뢰서들의 생산 공장 — 목록에서 "오창공장 · 외주 ○○" 로 (2026-11-02) */
  sites: WorkOrderSite[];
  /** 이어진 작업의뢰서 id — 대시보드 '이번 달 완료' 가 이 의뢰서들의 생산 기록으로 끝난 달을 본다 */
  work_order_ids: string[];
  /** 마지막으로 작업의뢰서를 이은 시각 — 이미 다 만든 의뢰서를 이어서 '완료' 가 된 때를 알려고 */
  last_linked_at: string | null;
  /** '작업의뢰서 등록 끝' 을 누른 상태 (lib/purchase-order/stage.ts) */
  wo_closed: boolean;
  /** 붙은 의뢰서는 다 만들었지만 의뢰서가 더 올 수 있어 완료로 보지 않는 상태 — 화면이 "추가 작업의뢰서 대기" 로 알린다 */
  awaiting_more: boolean;
}

/** '작업의뢰서 등록 끝' 이력 — 가장 늦은 것이 wo_closed 면 닫힌 상태. 표를 늘리지 않으려고 이력(events)에 남긴다 */
const CLOSE_ACTIONS = ['wo_closed', 'wo_reopened'];

/** 작업의뢰서별 생산 공장 (오창 · 외주 업체와 담당자) */
async function workOrderSites(supabase: SupabaseClient, ids: string[]) {
  const map = new Map<string, WorkOrderSite>();
  if (ids.length === 0) return map;
  // 이어진 의뢰서가 수백 장이면 `.in()` 한 번이 주소 길이 한도를 넘는다 — 묶음으로 나눠 읽는다 (2026-11-10 점검)
  const data = await fetchAllIn<{ id: string; production_site?: string | null; outsource_partner?: unknown }>(ids, (chunk, a, b) => supabase
    .from('dgflow_work_orders').select(`id, ${SITE_SELECT}`).in('id', chunk).order('id').range(a, b));
  for (const w of data) map.set(w.id, toWorkOrderSite(w));
  return map;
}

async function userNames(supabase: SupabaseClient, ids: (string | null)[]) {
  const unique = [...new Set(ids.filter(Boolean))] as string[];
  if (unique.length === 0) return new Map<string, string>();
  const { data } = await supabase.from('dgflow_users').select('id, name').in('id', unique);
  return new Map((data ?? []).map(u => [u.id as string, u.name as string]));
}

/** 작업의뢰서별 총 수량 · 생산 수량 */
async function workOrderProgress(supabase: SupabaseClient, ids: string[]) {
  const map = new Map<string, { total: number; produced: number }>();
  if (ids.length === 0) return map;
  // 품목이 1,000줄을 넘으면 잘려 진행률이 틀리고, 덜 읽힌 의뢰서가 '끝남' 으로 보여 정리(cleanup)가
  // 진행 중인 발주서 원본까지 지울 수 있었다 — 끝까지 나눠 읽는다 (2026-11-10 전체 점검)
  const data = await fetchAllIn<{ work_order_id: string; quantity: number | null; produced_quantity: number | null }>(ids, (chunk, a, b) => supabase
    .from('dgflow_work_order_items')
    .select('work_order_id, quantity, produced_quantity')
    .in('work_order_id', chunk)
    .order('id')
    .range(a, b));
  for (const r of data) {
    const p = map.get(r.work_order_id) ?? { total: 0, produced: 0 };
    p.total += r.quantity ?? 0;
    p.produced += Math.min(r.produced_quantity ?? 0, r.quantity ?? 0);
    map.set(r.work_order_id, p);
  }
  return map;
}

const PO_COLUMNS =
  'id, intake_number, customer_name, site_name, due_date, memo, created_by, assignee_id, stage, checked_at, checked_by, erp_saved_at, created_at';

/**
 * 목록 · 대시보드용 — 단계를 계산해 붙인다.
 *
 * **다 읽지 못하면 던진다** (2026-11-10 점검). 예전에는 포장을 `.in('purchase_order_id', 300개)` 한 번으로 읽고
 * 오류를 버려서, 주소 길이 한도에 걸리면 모든 건이 틀린 단계로 보였고, 1,000줄을 넘으면 잘려 포장 일부만 읽힌 건이
 * '완료' 로 계산될 수 있었다 — 그러면 '끝난 건 정리' 가 진행 중인 발주서 원본을 지운다. 틀린 목록보다 오류가 낫다.
 * `limit` 은 최근 몇 건까지 볼지 (1,000 을 넘으면 나눠 읽는다. 끝없이 = Infinity).
 * 기본값은 2,000건 — 예전 300건은 몇 달 쓰면 넘어, 오래 걸리는 진행 건이 목록에서 말없이 사라졌다 (2026-11-16 점검 P16).
 */
export async function listPurchaseOrders(supabase: SupabaseClient, opts: { limit?: number } = {}): Promise<PoSummary[]> {
  const limit = opts.limit ?? 2000;
  const rows = (await fetchAll<PoRow>((a, b) => a >= limit
    ? Promise.resolve({ data: [], error: null })
    : supabase
      .from('dgflow_purchase_orders')
      .select(PO_COLUMNS)
      .order('created_at', { ascending: false })
      .order('id')
      .range(a, Math.min(b, limit - 1)))).slice(0, limit);
  if (rows.length === 0) return [];

  const pkgs = await fetchAllIn<{ purchase_order_id: string; work_order_id: string | null; linked_at: string | null; sheet_name: string | null }>(
    rows.map(r => r.id),
    (chunk, a, b) => supabase
      .from('dgflow_purchase_order_packages')
      .select('purchase_order_id, work_order_id, linked_at, sheet_name')
      .in('purchase_order_id', chunk)
      .order('id')
      .range(a, b),
  );
  const byPo = new Map<string, typeof pkgs>();
  for (const p of pkgs) {
    const list = byPo.get(p.purchase_order_id);
    if (list) list.push(p); else byPo.set(p.purchase_order_id, [p]);
  }
  const linkedIds = [...new Set(pkgs.map(p => p.work_order_id).filter((v): v is string => !!v))];
  const [progress, sites] = await Promise.all([workOrderProgress(supabase, linkedIds), workOrderSites(supabase, linkedIds)]);
  const names = await userNames(supabase, rows.flatMap(r => [r.created_by, r.assignee_id]));
  // '작업의뢰서 등록 끝' 을 누른 건 — 포장이 있는 건의 이력만 읽는다(시각순, 가장 늦은 것이 이긴다)
  const closeEvents = await fetchAllIn<{ purchase_order_id: string; action: string }>(
    [...byPo.keys()],
    (chunk, a, b) => supabase
      .from('dgflow_purchase_order_events')
      .select('purchase_order_id, action')
      .in('purchase_order_id', chunk).in('action', CLOSE_ACTIONS)
      .order('created_at').order('id')
      .range(a, b),
  );
  const closedPo = new Map<string, boolean>();
  for (const e of closeEvents) closedPo.set(e.purchase_order_id, e.action === 'wo_closed');
  const now = new Date();

  return rows.map(r => {
    const own = byPo.get(r.id) ?? [];
    const mine = own.map(p => ({
      work_order_id: p.work_order_id,
      ...(p.work_order_id ? progress.get(p.work_order_id) : {}),
      manual: isManualPackage(p),
      linked_at: p.linked_at,
    }));
    const closeInfo = { closed: closedPo.get(r.id) === true, now };
    const derived = deriveStage(r.stage, mine, closeInfo);
    const workOrderIds = mine.map(p => p.work_order_id).filter((v): v is string => !!v);
    return {
      ...r,
      creator_name: names.get(r.created_by) ?? '-',
      assignee_name: r.assignee_id ? names.get(r.assignee_id) ?? '-' : null,
      derived,
      packages_total: mine.length,
      packages_linked: workOrderIds.length,
      stalled_days: stalledDays({ ...r, stage: derived }),
      produced: mine.reduce((n, p) => n + (p.produced ?? 0), 0),
      total: mine.reduce((n, p) => n + (p.total ?? 0), 0),
      sites: uniqueSites(mine.map(p => (p.work_order_id ? sites.get(p.work_order_id) : undefined))),
      work_order_ids: workOrderIds,
      last_linked_at: latest(own.map(p => p.linked_at)),
      wo_closed: closeInfo.closed,
      awaiting_more: r.stage !== 'cancelled' && awaitingMore(mine, closeInfo),
    };
  });
}

/** ISO 시각 중 가장 늦은 것 (없으면 null) */
function latest(list: (string | null)[]): string | null {
  let best: string | null = null;
  for (const t of list) if (t && (!best || new Date(t).getTime() > new Date(best).getTime())) best = t;
  return best;
}

/** 같은 공장(같은 외주 업체)은 한 번만 */
function uniqueSites(list: (WorkOrderSite | undefined)[]): WorkOrderSite[] {
  const seen = new Map<string, WorkOrderSite>();
  for (const s of list) if (s) seen.set(s.site === 'ochang' ? 'ochang' : `o:${s.partner?.name ?? ''}`, s);
  return [...seen.values()];
}

export interface PoFile {
  id: string;
  kind: 'order' | 'erp' | 'spec';
  file_name: string;
  mime_type: string;
  size_bytes: number;
  storage_prefix: string;
  chunk_count: number;
  sheet_name: string | null;
  created_at: string;
  purged_at: string | null;
}

export interface PoEvent {
  id: string;
  action: EventAction;
  detail: Record<string, unknown>;
  created_at: string;
  user_name: string;
}

export interface PoDetail extends PoSummary {
  checked_by_name: string | null;
  files: PoFile[];
  packages: PoPackage[];
  events: PoEvent[];
}

export async function loadPurchaseOrder(supabase: SupabaseClient, id: string): Promise<PoDetail | null> {
  const { data: po } = await supabase.from('dgflow_purchase_orders').select(PO_COLUMNS).eq('id', id).maybeSingle();
  if (!po) return null;
  const row = po as PoRow;

  const [filesRes, pkgsRes, eventsRes] = await Promise.all([
    supabase.from('dgflow_purchase_order_files').select('*').eq('purchase_order_id', id).order('created_at'),
    supabase.from('dgflow_purchase_order_packages').select('*').eq('purchase_order_id', id).order('sheet_name').order('seq'),
    supabase.from('dgflow_purchase_order_events').select('*').eq('purchase_order_id', id).order('created_at', { ascending: false }),
  ]);
  // 못 읽은 것을 빈 목록으로 두면 단계 · 파일이 틀리게 보인다 — 오류로 알린다 (2026-11-10 점검)
  const failed = filesRes.error ?? pkgsRes.error ?? eventsRes.error;
  if (failed) throw new Error(`발주 건을 읽지 못했습니다: ${failed.message}`);
  const files = filesRes.data;
  const pkgs = pkgsRes.data;
  const events = eventsRes.data;

  const woIds = (pkgs ?? []).map(p => p.work_order_id).filter(Boolean) as string[];
  const progress = await workOrderProgress(supabase, woIds);
  const wosRes = woIds.length
    ? await supabase.from('dgflow_work_orders').select(`id, work_order_number, ${SITE_SELECT}`).in('id', woIds)
    : { data: [], error: null };
  if (wosRes.error) throw new Error(`작업의뢰서를 읽지 못했습니다: ${wosRes.error.message}`);
  const wos = wosRes.data;
  const woNumber = new Map((wos ?? []).map(w => [w.id as string, w.work_order_number as string]));
  const woSite = new Map((wos ?? []).map(w => [w.id as string, toWorkOrderSite(w)]));

  const names = await userNames(supabase, [
    row.created_by, row.assignee_id, row.checked_by, ...(events ?? []).map(e => e.user_id),
  ]);

  const packages: PoPackage[] = (pkgs ?? []).map(p => ({
    ...p,
    work_order: p.work_order_id
      ? {
          id: p.work_order_id, work_order_number: woNumber.get(p.work_order_id) ?? '?',
          ...(progress.get(p.work_order_id) ?? { total: 0, produced: 0 }),
          site: woSite.get(p.work_order_id) ?? { site: 'ochang' as const, partner: null },
        }
      : null,
  }));
  const progressOf = packages.map(p => ({
    work_order_id: p.work_order_id, total: p.work_order?.total, produced: p.work_order?.produced,
    manual: isManualPackage(p), linked_at: p.linked_at,
  }));
  // 이력은 최신순으로 읽었다 — 처음 만나는 '등록 끝 / 다시 열기' 가 지금 상태다
  const lastClose = (events ?? []).find(e => CLOSE_ACTIONS.includes(e.action as string));
  const closeInfo = { closed: lastClose?.action === 'wo_closed', now: new Date() };
  const derived = deriveStage(row.stage, progressOf, closeInfo);

  return {
    ...row,
    creator_name: names.get(row.created_by) ?? '-',
    assignee_name: row.assignee_id ? names.get(row.assignee_id) ?? '-' : null,
    checked_by_name: row.checked_by ? names.get(row.checked_by) ?? '-' : null,
    derived,
    packages_total: packages.length,
    packages_linked: packages.filter(p => p.work_order_id).length,
    stalled_days: stalledDays({ ...row, stage: derived }),
    produced: packages.reduce((n, p) => n + (p.work_order?.produced ?? 0), 0),
    total: packages.reduce((n, p) => n + (p.work_order?.total ?? 0), 0),
    sites: uniqueSites(packages.map(p => p.work_order?.site)),
    work_order_ids: woIds,
    last_linked_at: latest(packages.map(p => p.linked_at)),
    wo_closed: closeInfo.closed,
    awaiting_more: row.stage !== 'cancelled' && awaitingMore(progressOf, closeInfo),
    files: (files ?? []) as PoFile[],
    packages,
    events: (events ?? []).map(e => ({ ...e, user_name: e.user_id ? names.get(e.user_id) ?? '-' : '시스템' })) as PoEvent[],
  };
}
