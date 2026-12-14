import { createServerSupabaseClient, createServiceRoleClient } from '@/lib/supabase/server';
import { contactsForWorkOrders, type SiteContact } from '@/lib/production/contacts';
import { SITE_SELECT, telHref, toWorkOrderSite } from '@/lib/work-order/site';
import SiteBadge from '@/components/work-order/SiteBadge';
import { workOrderLabels, type WorkOrderLabelSource } from '@/lib/work-order/labels';
import { Card, CardContent } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { buttonVariants } from '@/components/ui/button';
import Progress from '@/components/ui/progress';
import PageHeader from '@/components/layout/PageHeader';
import Link from 'next/link';
import Pagination from '@/components/ui/pagination';
import { chipClass } from '@/components/ui/chip';
import RemainingItems, { type RemainingGroup, type RemainingItem } from '@/components/production/RemainingItems';
import ListSearch, { searchCondition } from '@/components/work-order/ListSearch';
import WorkOrderStatusBadge from '@/components/work-order/WorkOrderStatusBadge';
import { Badge } from '@/components/ui/badge';
import { loadReceipts } from '@/lib/work-order/receipts';
import { loadDeliveries } from '@/lib/production/delivery-store';
import { deliveredByWorkOrder } from '@/lib/production/delivery';
import { Factory, ScanLine, ClipboardList, Phone, FileUp } from 'lucide-react';
import { fetchAll, fetchAllIn } from '@/lib/supabase/fetch-all';
import { getCurrentUser } from '@/lib/auth/get-user';
import { hasPermission } from '@/lib/auth/role-guard';
import { MES_COMMIT_ENABLED } from '@/lib/production/mes';

const PAGE_SIZE = 20;

export default async function ProductionPage({ searchParams }: { searchParams: Promise<{ page?: string; view?: string; q?: string }> }) {
  const params = await searchParams;
  // done — 생산을 끝낸 의뢰서 (2026-11-16 요청 —
  // MES 생산실적으로 만든 의뢰서는 처음부터 '완료' 라 진행 중 목록에 안 나왔다)
  const view = params.view === 'remaining' ? 'remaining' : params.view === 'outsource' ? 'outsource' : params.view === 'done' ? 'done' : 'orders';
  const listStatuses = view === 'done' ? ['completed'] : ['pending', 'in_progress'];
  const page = parseInt(params.page || '1');
  const offset = (page - 1) * PAGE_SIZE;

  const supabase = await createServerSupabaseClient();
  // MES 생산실적 가져오기는 생산 입력을 할 수 있는 사람에게만 (2026-11-13).
  // 등록이 잠겨 있는 동안(MES_COMMIT_ENABLED = false, 요청)은 관리자에게만 보인다 —
  // 직원이 올려 보고 등록이 안 돼 헷갈리지 않게 (2026-11-15 배포)
  const me = await getCurrentUser();
  const canImportMes = !!me && (MES_COMMIT_ENABLED ? hasPermission(me, 'production:input') : me.role === 'master');

  // 남은 품목 — 진행 중 의뢰서의 품목 중 잔여가 있는 것. 열끼리 비교는 쿼리로 못 해 여기서 거른다
  // 진행 중 의뢰서가 1,000건을 넘으면 남은 품목이 말없이 잘렸다 — 끝까지 나눠 읽는다 (2026-11-16 점검 P16)
  // 2026-12-14: 의뢰서 2,500건 · 품목 3만 4천 줄이 되자 이 화면이 24초 걸렸다. '남은 품목' 탭이 아니면 품목은 개수만 세면 되므로
  // 수량 두 칸만 읽고, 마지막 생산일 · 담당자도 그 탭에서만 찾는다 (화면에 보이는 것은 그대로).
  const isRemaining = view === 'remaining';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const openOrders: any[] = await fetchAll<any>((a, b) => supabase
    .from('dgflow_work_orders')
    .select(isRemaining ? `
      id, work_order_number, delivery_date, created_at, customer_label, site_label,
      order:dgflow_orders(customer:dgflow_customers(short_name), site:dgflow_sites(site_name)),
      items:dgflow_work_order_items(id, product_name, width_mm, height_mm, quantity, produced_quantity, sort_order, item_no, remark)
    ` : 'id, created_at, items:dgflow_work_order_items(quantity, produced_quantity)')
    .in('status', ['pending', 'in_progress'])
    // 오창공장의 할 일만 — 외주로 준 의뢰서는 '외주' 에서 따로 본다 (2026-11-02)
    .eq('production_site', 'ochang')
    .order('id').range(a, b)).catch((e: unknown) => { console.error('[production] 진행 중 의뢰서', e); return []; });

  // 남은 품목 — 의뢰서별로 묶고 납기 가까운 것부터, 납기가 없으면 뒤로 (그 안에서는 먼저 등록한 것부터)
  const remainingAll: RemainingGroup[] = (openOrders || [])
    .map(wo => {
      const labels = workOrderLabels(wo as unknown as WorkOrderLabelSource);
      const items = ((wo.items || []) as RemainingItem[])
        .filter(i => i.quantity - i.produced_quantity > 0)
        .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
      return {
        id: wo.id, work_order_number: wo.work_order_number, delivery_date: wo.delivery_date,
        customer: labels.customer ?? null, site: labels.site ?? null, items, created_at: wo.created_at as string,
        last_produced: null, contact: null,
      };
    })
    .filter(g => g.items.length > 0)
    .sort((a, b) => (a.delivery_date ?? '9999').localeCompare(b.delivery_date ?? '9999') || a.created_at.localeCompare(b.created_at));

  // 2026-12-14: 남은 의뢰서가 2,376건이 되자 이 탭이 한 화면 95MB · 27초가 됐다 → 20건씩 쪽을 나누고,
  // 마지막 생산일 · 담당자(2026-10-30 피드백 — 오래 밀린 미작업 · 누구 건인지)는 지금 쪽에 보이는 의뢰서만 찾는다
  const pageGroups = isRemaining ? remainingAll.slice(offset, offset + PAGE_SIZE) : [];
  const pageIds = pageGroups.map(g => g.id);
  const lastProduced = new Map<string, string>();
  if (pageIds.length > 0) {
    const lastLogs = await fetchAllIn<{ work_order_id: string; production_date: string }>(pageIds, (chunk, a, b) => supabase
      .from('dgflow_production_logs').select('work_order_id, production_date')
      .in('work_order_id', chunk).order('production_date', { ascending: false }).order('id').range(a, b)).catch(() => []);
    for (const l of lastLogs) {
      const prev = lastProduced.get(l.work_order_id);
      if (!prev || l.production_date > prev) lastProduced.set(l.work_order_id, l.production_date);
    }
  }
  // 담당자 — '남은 품목' 탭은 지금 쪽의 의뢰서, 다른 탭은 아래 목록에 보이는 의뢰서만 (목록을 읽은 뒤 채운다)
  let contacts = pageIds.length > 0 ? await contactsForWorkOrders(createServiceRoleClient(), pageIds) : new Map<string, SiteContact>();
  const remainingGroups: RemainingGroup[] = pageGroups.map(g => ({
    ...g, last_produced: lastProduced.get(g.id) ?? null, contact: contacts.get(g.id) ?? null,
  }));
  const remainingItemCount = remainingAll.reduce((s, g) => s + g.items.length, 0);
  const today = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);

  const q = (params.q ?? '').trim();
  const search = searchCondition(q);
  let listQuery = supabase
    .from('dgflow_work_orders')
    .select(`
      *,
      order:dgflow_orders(customer:dgflow_customers(short_name), site:dgflow_sites(site_name)),
      items:dgflow_work_order_items(quantity, produced_quantity)
    `, { count: 'exact' })
    .in('status', listStatuses)
    .eq('production_site', 'ochang');
  if (search) listQuery = listQuery.or(search);
  // 완료 목록은 의뢰번호 큰 것(최근)부터 — MES 의뢰서는 한꺼번에 등록돼 등록 시각으로는 순서가 없다
  const { data: workOrders, count } = await (view === 'done'
    ? listQuery.order('work_order_number', { ascending: false })
    : listQuery.order('created_at', { ascending: false }))
    .range(offset, offset + PAGE_SIZE - 1);
  const { count: doneCount } = await supabase.from('dgflow_work_orders').select('id', { count: 'exact', head: true })
    .eq('status', 'completed').eq('production_site', 'ochang');

  // 납품 수량 · 수신 확인 — 표가 생기기 전에는 빈 값으로 온다
  const listIds = (workOrders || []).map(wo => wo.id as string);
  const service = createServiceRoleClient();
  if (!isRemaining) contacts = await contactsForWorkOrders(service, listIds);
  const [{ logs: deliveries }, { storage: receiptStorage, receipts }] = await Promise.all([
    loadDeliveries(service, listIds), loadReceipts(service, listIds),
  ]);
  const delivered = deliveredByWorkOrder(deliveries);

  // 완료 목록 — 의뢰서마다 첫 · 마지막 생산일
  const producedSpan = new Map<string, { first: string; last: string }>();
  if (view === 'done' && listIds.length > 0) {
    const spanLogs = await fetchAllIn<{ work_order_id: string; production_date: string }>(listIds, (chunk, a, b) => supabase
      .from('dgflow_production_logs').select('work_order_id, production_date')
      .in('work_order_id', chunk).order('production_date').order('id').range(a, b)).catch(() => []);
    for (const l of spanLogs) {
      const s = producedSpan.get(l.work_order_id);
      if (!s) producedSpan.set(l.work_order_id, { first: l.production_date, last: l.production_date });
      else {
        if (l.production_date < s.first) s.first = l.production_date;
        if (l.production_date > s.last) s.last = l.production_date;
      }
    }
  }

  // 외주로 준 진행 중 의뢰서 — 업체 · 담당자 · 발주서 올린 사람
  const { data: outsourced } = await supabase
    .from('dgflow_work_orders')
    .select(`
      id, work_order_number, delivery_date, customer_label, site_label, ${SITE_SELECT},
      order:dgflow_orders(customer:dgflow_customers(short_name), site:dgflow_sites(site_name)),
      items:dgflow_work_order_items(quantity, produced_quantity)
    `)
    .in('status', ['pending', 'in_progress'])
    .eq('production_site', 'outsource')
    .order('delivery_date', { ascending: true, nullsFirst: false });
  const outsourceContacts = await contactsForWorkOrders(createServiceRoleClient(), (outsourced || []).map(w => w.id as string));

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <PageHeader
        title="생산 현황"
        description={view === 'remaining'
          ? '생산이 남은 품목입니다. 납기가 가까운 작업의뢰서부터 표시됩니다.'
          : view === 'outsource'
            ? '외주로 지정한 작업의뢰서의 생산 업체와 담당자 연락처를 확인합니다.'
          : view === 'done'
            ? '오창공장에서 생산을 마친 작업의뢰서입니다. MES 생산실적으로 등록한 지난 작업의뢰서도 여기에 있습니다.'
            : '오창공장에서 생산할 진행 중인 작업의뢰서입니다. 생산 입력에서 당일 생산 수량을 입력하세요.'}
        actions={
          <>
            {canImportMes && (
              <Link href="/production/mes-import" className={buttonVariants({ variant: 'outline' })}>
                <FileUp />MES 실적 가져오기
              </Link>
            )}
            <Link href="/production/report" className={buttonVariants({ variant: 'outline' })}>
              <ClipboardList />생산일지
            </Link>
          </>
        }
      />

      <nav className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 [scrollbar-width:none]">
        <Link href="/production" className={chipClass(view === 'orders', 'shrink-0 whitespace-nowrap')}>작업의뢰서별</Link>
        <Link href="/production?view=remaining" className={chipClass(view === 'remaining', 'shrink-0 whitespace-nowrap')}>
          남은 품목<span className="tabular opacity-80">{remainingItemCount}</span>
        </Link>
        <Link href="/production?view=outsource" className={chipClass(view === 'outsource', 'shrink-0 whitespace-nowrap')}>
          외주<span className="tabular opacity-80">{(outsourced || []).length}</span>
        </Link>
        <Link href="/production?view=done" className={chipClass(view === 'done', 'shrink-0 whitespace-nowrap')}>
          생산 완료<span className="tabular opacity-80">{(doneCount ?? 0).toLocaleString()}</span>
        </Link>
      </nav>

      {(view === 'orders' || view === 'done') && <ListSearch action="/production" value={q} view={view === 'done' ? 'done' : undefined} />}

      {view === 'remaining' ? <>
        <RemainingItems groups={remainingGroups} all={remainingAll} today={today} />
        <Pagination totalCount={remainingAll.length} pageSize={PAGE_SIZE} />
      </>
      : view === 'outsource' ? <OutsourceList rows={(outsourced || []).map(wo => ({
          id: wo.id as string,
          number: wo.work_order_number as string,
          labels: workOrderLabels(wo as unknown as WorkOrderLabelSource),
          delivery: (wo.delivery_date as string | null) ?? null,
          site: toWorkOrderSite(wo),
          progress: progressOf(wo.items),
          contact: outsourceContacts.get(wo.id as string) ?? null,
        }))} />
      : <>
      {/* 폰 — 작업의뢰서당 카드 */}
      <div className="space-y-3 md:hidden">
        {(!workOrders || workOrders.length === 0) && <Empty done={view === 'done'} />}
        {(workOrders || []).map(wo => {
          const labels = workOrderLabels(wo);
          const p = progressOf(wo.items);
          return (
            <Card key={wo.id} size="sm">
              <CardContent className="space-y-3">
                <Link href={`/work-orders/${wo.id}`} className="block">
                  <p className="font-bold">{wo.work_order_number}
                    <span className="ml-2 font-medium text-muted-foreground">{labels.customer ?? ''}</span></p>
                  <span className="mt-1 flex flex-wrap gap-1">
                    <WorkOrderStatusBadge status={wo.status} totals={{ quantity: p.total, produced: p.done, delivered: delivered.get(wo.id) ?? 0 }} />
                    {receiptStorage === 'db' && !receipts.has(wo.id) && <Badge variant="warning">수신 미확인</Badge>}
                  </span>
                  <p className="truncate text-sm text-muted-foreground">{labels.site ?? '-'}</p>
                </Link>
                <ContactLine contact={contacts.get(wo.id) ?? null} />
                <div className="flex items-center gap-3">
                  <Progress value={p.percent} className="flex-1" />
                  <span className="tabular shrink-0 text-sm"><b>{p.done}</b>/{p.total}</span>
                </div>
                {view === 'done' && <p className="tabular text-sm text-muted-foreground">생산일 {spanText(producedSpan.get(wo.id))}</p>}
                <Link href={`/production/${wo.id}`} className={buttonVariants({ size: 'lg', variant: view === 'done' ? 'outline' : 'default', className: 'w-full' })}>
                  <Factory />{view === 'done' ? '생산 기록' : '생산 입력'}
                </Link>
              </CardContent>
            </Card>
          );
        })}
      </div>

      {/* PC — 표 */}
      <Card className="hidden py-0 md:flex">
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-5">의뢰번호</TableHead>
                <TableHead>거래처</TableHead>
                <TableHead>현장</TableHead>
                <TableHead>발주서 등록자</TableHead>
                <TableHead>상태</TableHead>
                <TableHead className="text-right">완료 / 의뢰</TableHead>
                <TableHead className="w-52">{view === 'done' ? '생산일' : '진행률'}</TableHead>
                <TableHead className="pr-5 text-right"></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(!workOrders || workOrders.length === 0) ? (
                <TableRow><TableCell colSpan={8} className="p-6"><Empty done={view === 'done'} /></TableCell></TableRow>
              ) : workOrders.map(wo => {
                // ERP 에서 등록한 작업의뢰서는 주문이 없어 자신의 라벨을 쓴다
                const labels = workOrderLabels(wo);
                const p = progressOf(wo.items);
                return (
                  <TableRow key={wo.id}>
                    <TableCell className="pl-5">
                      <Link href={`/work-orders/${wo.id}`} className="font-bold text-brand-800 hover:underline">
                        {wo.work_order_number}
                      </Link>
                    </TableCell>
                    <TableCell className="font-medium">{labels.customer ?? '-'}</TableCell>
                    <TableCell className="max-w-[240px] truncate text-muted-foreground">{labels.site ?? '-'}</TableCell>
                    <TableCell><ContactLine contact={contacts.get(wo.id) ?? null} /></TableCell>
                    <TableCell>
                      <span className="flex flex-wrap items-center gap-1">
                        <WorkOrderStatusBadge status={wo.status} totals={{ quantity: p.total, produced: p.done, delivered: delivered.get(wo.id) ?? 0 }} />
                        {receiptStorage === 'db' && !receipts.has(wo.id) && <Badge variant="warning">수신 미확인</Badge>}
                      </span>
                    </TableCell>
                    <TableCell className="tabular text-right"><b>{p.done}</b><span className="text-muted-foreground"> / {p.total}</span></TableCell>
                    <TableCell>{view === 'done'
                      ? <span className="tabular text-sm text-muted-foreground">{spanText(producedSpan.get(wo.id))}</span>
                      : <Progress value={p.percent} />}</TableCell>
                    <TableCell className="pr-5 text-right">
                      <Link href={`/production/${wo.id}`} className={buttonVariants({ size: 'sm', variant: view === 'done' ? 'outline' : 'default' })}>
                        <Factory />{view === 'done' ? '생산 기록' : '생산 입력'}
                      </Link>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
      <Pagination totalCount={count || 0} pageSize={PAGE_SIZE} />
      </>}
    </div>
  );
}

function progressOf(items: unknown) {
  const list = items as { quantity: number; produced_quantity: number }[];
  const total = list.reduce((s, i) => s + i.quantity, 0);
  const done = list.reduce((s, i) => s + i.produced_quantity, 0);
  return { total, done, percent: total > 0 ? Math.round(done / total * 100) : 0 };
}

/** 발주서 올린 사람 — 이름 · 전화(누르면 전화 걸기) */
function ContactLine({ contact }: { contact: SiteContact | null }) {
  if (!contact) return <span className="text-xs text-muted-foreground">-</span>;
  return (
    <span className="flex flex-wrap items-center gap-x-1.5 text-sm">
      <span className="font-medium">{contact.name}</span>
      {contact.phone && (
        <a href={telHref(contact.phone)} className="inline-flex items-center gap-0.5 text-xs font-semibold text-brand-800 hover:underline">
          <Phone className="h-3 w-3" />{contact.phone}
        </a>
      )}
    </span>
  );
}

interface OutsourceRow {
  id: string;
  number: string;
  labels: { customer?: string | null; site?: string | null };
  delivery: string | null;
  site: ReturnType<typeof toWorkOrderSite>;
  progress: { total: number; done: number; percent: number };
  contact: SiteContact | null;
}

/** 외주로 준 의뢰서 — 어느 업체 · 누구에게 물을지, 발주서를 올린 사람 */
function OutsourceList({ rows }: { rows: OutsourceRow[] }) {
  if (rows.length === 0) {
    return (
      <div className="rounded-xl border border-dashed bg-card py-10 text-center text-sm text-muted-foreground">
        진행 중인 외주 작업의뢰서가 없습니다. 작업의뢰서 상세 화면에서 생산 공장을 외주로 변경할 수 있습니다.
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">외주로 지정한 작업의뢰서입니다. 오창공장 생산 현황과 남은 품목에서는 제외됩니다.</p>
      {rows.map(r => (
        <Card key={r.id} size="sm">
          <CardContent className="flex flex-wrap items-center gap-x-6 gap-y-3">
            <div className="min-w-0 flex-1 basis-56">
              <Link href={`/work-orders/${r.id}`} className="font-bold text-brand-800 hover:underline">{r.number}</Link>
              <span className="ml-2 font-medium">{r.labels.customer ?? ''}</span>
              <p className="truncate text-sm text-muted-foreground">{r.labels.site ?? '-'}{r.delivery && ` · 납기 ${r.delivery}`}</p>
            </div>
            <div className="min-w-0 basis-64">
              <SiteBadge value={r.site} withContact />
            </div>
            <div className="min-w-0 basis-48">
              <p className="text-xs text-muted-foreground">발주서 등록자</p>
              <ContactLine contact={r.contact} />
            </div>
            <div className="flex w-40 items-center gap-2">
              <Progress value={r.progress.percent} className="flex-1" />
              <span className="tabular shrink-0 text-xs"><b>{r.progress.done}</b>/{r.progress.total}</span>
            </div>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

/** 첫 생산일 – 마지막 생산일 (하루면 하루만) */
function spanText(span: { first: string; last: string } | undefined) {
  if (!span) return '-';
  return span.first === span.last ? span.first : `${span.first} – ${span.last}`;
}

function Empty({ done = false }: { done?: boolean }) {
  if (done) {
    return <p className="py-6 text-center text-sm text-muted-foreground">생산을 마친 작업의뢰서가 없습니다.</p>;
  }
  return (
    <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed bg-card py-10 text-center">
      <p className="text-sm text-muted-foreground">진행 중인 생산이 없습니다.</p>
      <Link href="/work-orders/receive" className={buttonVariants({ variant: 'outline' })}>
        <ScanLine />작업의뢰서 등록
      </Link>
    </div>
  );
}
