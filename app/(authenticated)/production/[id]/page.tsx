'use client';

import { Fragment, useEffect, useRef, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/client';
import { fetchAll } from '@/lib/supabase/fetch-all';
import { workOrderLabels, type WorkOrderLabelSource } from '@/lib/work-order/labels';
import { cn } from '@/lib/utils';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import Progress from '@/components/ui/progress';
import Segmented from '@/components/ui/segmented';
import PageHeader from '@/components/layout/PageHeader';
import { Save, CheckCircle, CheckCheck, SlidersHorizontal, Sun, Moon, Pencil, ChevronUp, Settings2, Plus, ClipboardList, CalendarDays, Truck } from 'lucide-react';
import ProductionCards from '@/components/production/ProductionCards';
import ProductionLogList, { type ProductionLog } from '@/components/production/ProductionLogList';
import ProductionByDate from '@/components/production/ProductionByDate';
import QtyStepper from '@/components/production/QtyStepper';
import RemarkText from '@/components/production/RemarkText';
import LinesEditor from '@/components/production/LinesEditor';
import { useProductionLines } from '@/components/production/useProductionLines';
import { useCurrentUser } from '@/components/layout/CurrentUser';
import { hasAnyPermission } from '@/lib/auth/role-guard';
import { activeLines, lineName } from '@/lib/production/lines';
import { blockTotals, itemNo, productionDaysByItem, sizeText } from '@/lib/production/item-view';
import type { SiteContact } from '@/lib/production/contacts';
import { SITE_SELECT, toWorkOrderSite } from '@/lib/work-order/site';
import { CONTACT_EDITORS } from '@/lib/work-order/site-server';
import ContactCard from '@/components/work-order/ContactCard';
import SiteBadge from '@/components/work-order/SiteBadge';
import ReceiptButton from '@/components/work-order/ReceiptButton';
import { isMesOrder } from '@/lib/production/mes-orders';
import { useWorkDate } from '@/components/production/useWorkDate';
import { isFutureDate, relativeDayLabel } from '@/lib/production/work-date';

interface WorkOrderItem {
  id: string;
  product_name: string;
  width_mm: number;
  height_mm: number;
  quantity: number;
  produced_quantity: number;
  area_m2: number;
  /** 작업의뢰서 비고 — 동 · 호 · 위치. 현장 시공자가 이걸 보고 유리를 붙인다 */
  remark: string | null;
  sort_order: number;
  /** 종이 작업의뢰서의 NO (마이그레이션 021) */
  item_no: number | null;
}

/** 연결이 끊겨 서버에 들어갔는지 모르는 저장 — 다음에 저장하기 전에 기록을 다시 읽어 확인한다 */
interface UnsureSave { itemId: string; qty: number; date: string; shift: 'day' | 'night'; line: number }

type WorkOrderHead = WorkOrderLabelSource & { work_order_number: string; production_site?: string | null; outsource_partner?: unknown; notes?: string | null };

export default function ProductionInputPage() {
  const params = useParams();
  const supabase = createClient();
  const workOrderId = params.id as string;

  const [items, setItems] = useState<WorkOrderItem[]>([]);
  const [workOrder, setWorkOrder] = useState<WorkOrderHead | null>(null);
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  // 화면을 켜 둔 채 날이 바뀌면(날짜를 직접 고르지 않았을 때) 오늘로 따라간다 (점검 P14)
  const { date: productionDate, setDate: setProductionDate, today, rolledFrom } = useWorkDate();
  const [shift, setShift] = useState<'day' | 'night'>('day');
  const [lineNumber, setLineNumber] = useState('1');
  // 호기 — 이름을 바꾸고 더할 수 있다 (표가 생기기 전에는 1호기 · 2호기)
  const { lines, storage: linesStorage, reload: reloadLines } = useProductionLines();
  const [editingLines, setEditingLines] = useState(false);
  const me = useCurrentUser();
  const canEditLines = !!me && hasAnyPermission(me, ['production:input', 'admin:master']);
  const canAssignContact = !!me && hasAnyPermission(me, CONTACT_EDITORS);
  /** 발주서 올린 사람 — undefined 는 아직 받는 중 */
  const [contact, setContact] = useState<SiteContact | null | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState('');
  /** 품목 · 기록 읽기 실패 — 예전에는 오류를 버려 빈 화면이나 모자란 기록이 그대로 보였다 (2026-11-10 점검) */
  const [loadError, setLoadError] = useState('');
  /** 폰에서는 생산일자·주야간·호기를 접어 둔다. 교대마다 한 번 정하는 값이다 */
  const [showOptions, setShowOptions] = useState(false);
  const [logs, setLogs] = useState<ProductionLog[]>([]);
  /** "수정" 을 눌러 기록을 펼친 품목 */
  const [editItemId, setEditItemId] = useState<string | null>(null);
  /** 남은 품목에 한 번에 더할 장수 — 1장뿐 아니라 숫자를 바꿀 수 있다 (2026-11-06 회의) */
  const [stepQty, setStepQty] = useState('1');
  /** 품목별(입력) · 날짜별(언제 무엇을 만들었나) — 한 의뢰서를 한 달씩 만들 때 날짜로 본다 (2026-11-02).
   *  납품 입력은 2026-11-09 사이드바 '납품' 메뉴(/deliveries)로 옮겼다 — 탭 줄 오른쪽 링크로 간다 */
  const [view, setView] = useState<'items' | 'dates'>('items');
  /** 수신 확인 전이면 생산을 못 넣는다 (2026-11-09) — 서버도 같은 판정으로 막는다 */
  const [receiptNeeded, setReceiptNeeded] = useState(false);
  /** 응답을 못 받은 저장과, 그 저장을 보내기 전에 있던 기록 id — 두 번 들어가지 않게 다음 저장 전에 대조한다 (점검 P15) */
  const unsure = useRef<{ known: Set<string>; saves: UnsureSave[] } | null>(null);

  useEffect(() => {
    supabase.from('dgflow_work_orders')
      .select(`work_order_number, customer_label, site_label, notes, ${SITE_SELECT}, order:dgflow_orders(customer:dgflow_customers(short_name), site:dgflow_sites(site_name))`)
      .eq('id', workOrderId).single()
      .then(({ data }) => setWorkOrder(data as unknown as WorkOrderHead));
    loadItems();
    loadLogs();
    loadContact();
    fetch(`/api/work-orders/${workOrderId}/receipt`).then(r => (r.ok ? r.json() : null))
      .then(b => setReceiptNeeded(!!b?.required)).catch(() => {});
  }, [workOrderId]);

  /** 공사 담당자 — 발주서 올린 사람, 없으면 그 현장에 정해 둔 담당자 (lib/production/contacts.ts) */
  function loadContact() {
    fetch(`/api/work-orders/${workOrderId}/contact`).then(r => (r.ok ? r.json() : null))
      .then(b => setContact(b?.contact ?? null)).catch(() => {});
  }

  // 1,000줄에서 잘리지 않게 끝까지 나눠 읽는다 — 한 의뢰서를 한 달씩 만들면 기록이 1,000줄을 넘을 수 있다 (2026-11-10 점검).
  // 실패하면 던지지 않고 화면에 알린다 — 저장 · 삭제 뒤 다시 읽기가 실패해도 '저장 못 함' 으로 오해하지 않게
  async function loadItems() {
    try {
      const data = await fetchAll<WorkOrderItem>((from, to) => supabase.from('dgflow_work_order_items')
        .select('*').eq('work_order_id', workOrderId).order('sort_order').order('id').range(from, to));
      setItems(data);
      setLoadError('');
    } catch (e) {
      setLoadError(`품목을 불러오지 못했습니다 — 새로고침하세요. (${e instanceof Error ? e.message : e})`);
    }
  }

  async function loadLogs() {
    try {
      const data = await fetchAll<ProductionLog>((from, to) => supabase
        .from('dgflow_production_logs')
        .select('id, work_order_item_id, production_date, quantity_completed, area_m2, shift, line_number, item:dgflow_work_order_items(product_name, width_mm, height_mm, quantity)')
        .eq('work_order_id', workOrderId)
        .order('production_date', { ascending: false })
        .order('created_at', { ascending: false })
        .order('id')
        .range(from, to) as unknown as PromiseLike<{ data: ProductionLog[] | null; error: { message: string } | null }>);
      setLogs(data);
      setLoadError('');
      return data;
    } catch (e) {
      setLoadError(`생산 기록을 불러오지 못했습니다 — 새로고침하세요. (${e instanceof Error ? e.message : e})`);
      return null;
    }
  }

  /** 기록을 고치거나 지우면 품목의 완료 수량도 바뀐다 */
  async function reload() {
    const [, fresh] = await Promise.all([loadItems(), loadLogs()]);
    return fresh;
  }

  /**
   * 응답을 못 받은 저장이 실제로는 들어갔는지 — 그 저장 전에 없던 기록 가운데 품목 · 날짜 · 주야 · 호기 · 수량이 같은 것이 있으면 들어간 것이다.
   * 들어간 것으로 확인된 품목 id 를 돌려준다. 기록을 못 읽었으면(fresh 가 null) 아무것도 확인하지 못한다
   */
  function confirmUnsure(fresh: ProductionLog[] | null): Set<string> {
    const done = new Set<string>();
    const pending = unsure.current;
    if (!pending || !fresh) return done;
    const used = new Set<string>();
    for (const s of pending.saves) {
      const hit = fresh.find(l => !pending.known.has(l.id) && !used.has(l.id) && l.work_order_item_id === s.itemId
        && l.production_date === s.date && l.quantity_completed === s.qty
        && (l.shift ?? 'day') === s.shift && (l.line_number ?? 1) === s.line);
      if (hit) { used.add(hit.id); done.add(s.itemId); }
    }
    unsure.current = null;
    return done;
  }

  const setQty = (itemId: string, value: string) => {
    if (receiptNeeded) return;
    setQuantities(prev => ({ ...prev, [itemId]: value.replace(/[^0-9]/g, '') }));
  };

  // 입력된 항목이 있는지 확인
  const hasInput = Object.values(quantities).some(v => parseInt(v) > 0);
  // 잔여보다 많이 친 품목 — 저장하면 생산량이 의뢰량을 넘으므로 고칠 때까지 막는다
  // MES 로 만든 의뢰서는 의뢰 수량도 MES 바코드 기준 — 덜 찍힌 장을 더 넣으면 의뢰 수량이 같이 는다(서버 lib/production/mes-quantity.ts)
  const mesMade = isMesOrder(workOrder?.notes);
  const overCount = mesMade ? 0 : items.filter(i => (parseInt(quantities[i.id]) || 0) > i.quantity - i.produced_quantity).length;

  // 전체 저장
  async function handleSaveAll() {
    let entries = Object.entries(quantities).filter(([_, v]) => parseInt(v) > 0);
    if (entries.length === 0) return;

    setSaving(true);
    setSaveError('');
    // 지난번에 응답을 못 받은 저장이 있으면, 다시 보내기 전에 기록부터 읽어 이미 들어간 것은 뺀다 — 두 번 들어가지 않게 (점검 P15)
    let known = new Set(logs.map(l => l.id));
    if (unsure.current) {
      const fresh = await loadLogs();
      if (!fresh) {
        setSaving(false);
        setSaveError('인터넷 연결을 확인하세요. 지난번 저장이 들어갔는지 확인한 뒤에 다시 저장합니다 — 입력한 수량은 그대로 두었습니다.');
        return;
      }
      const already = confirmUnsure(fresh);
      known = new Set(fresh.map(l => l.id));
      if (already.size > 0) {
        entries = entries.filter(([id]) => !already.has(id));
        setQuantities(Object.fromEntries(entries));
        await loadItems();
        if (entries.length === 0) {
          setSaving(false);
          setSaved(true);
          setTimeout(() => setSaved(false), 3000);
          return;
        }
      }
    }
    const lost: UnsureSave[] = [];
    // 저장에 실패한 품목은 입력칸에 남겨 다시 누를 수 있게 한다 — 예전에는 409 말고는 실패를 무시하고
    // 칸을 비운 뒤 "저장했습니다" 를 띄웠다(세션 만료 · 의뢰 수량 넘김 · 네트워크 오류). 2026-11-10 전체 점검
    const failed: Record<string, string> = {};
    const reasons: string[] = [];
    try {
      for (const [itemId, qty] of entries) {
        let res: Response;
        try {
          res = await fetch('/api/production', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              work_order_id: workOrderId,
              work_order_item_id: itemId,
              quantity_completed: parseInt(qty),
              production_date: productionDate,
              log_type: 'partial',
              shift,
              line_number: parseInt(lineNumber),
            }),
          });
        } catch {
          failed[itemId] = qty;
          lost.push({ itemId, qty: parseInt(qty), date: productionDate, shift, line: parseInt(lineNumber) });
          reasons.push('인터넷 연결이 끊겼습니다');
          continue;
        }
        // 그 사이 수신 확인이 필요해졌으면(다른 사람이 화면을 연 채로) 멈추고 알린다
        if (res.status === 409) {
          setReceiptNeeded(true);
          for (const [id, q] of entries) if (!(id in failed)) failed[id] = q;
          break;
        }
        if (!res.ok) {
          failed[itemId] = qty;
          const body = await res.json().catch(() => ({}));
          reasons.push(res.status === 401 ? '로그인이 만료되었습니다 — 새로고침 후 다시 로그인하세요' : body.error || `저장 실패(${res.status})`);
        }
      }
    } finally {
      // 응답을 못 받은 저장은 서버에 들어갔을 수도 있다 — 기록을 다시 읽어 들어간 것은 칸에서 지운다.
      // 지금도 못 읽으면 기억해 두었다가 다음 저장 전에 확인한다
      if (lost.length > 0) unsure.current = { known, saves: lost };
      const fresh = await reload();
      if (lost.length > 0 && fresh) for (const id of confirmUnsure(fresh)) delete failed[id];
      setQuantities(failed);
      setSaving(false);
    }
    if (Object.keys(failed).length > 0) {
      setSaveError(`${Object.keys(failed).length}개 품목을 저장하지 못했습니다 — ${[...new Set(reasons)].join(' / ') || '수신 확인이 필요합니다'}. 저장 못 한 수량은 칸에 남겨 두었습니다.`);
      return;
    }
    setSaved(true);
    setTimeout(() => setSaved(false), 3000);
  }

  // 전량 완료 — 남은 수량을 입력칸에만 채운다. 확인하고 고친 뒤 "전체 저장" 으로 저장한다
  function handleAllComplete() {
    setQuantities(prev => {
      const next = { ...prev };
      for (const item of items) {
        const remaining = item.quantity - item.produced_quantity;
        if (remaining > 0) next[item.id] = String(remaining);
      }
      return next;
    });
  }

  // n장씩 채우기 — 남은 품목마다 칸에 n장을 더한다(잔여를 넘지 않게). 누를 때마다 n장씩 는다
  // (2026-10-31 피드백 "전량 채우기 말고 전체 다 1장씩 채우기도", 2026-11-06 "1장 말고 다른 숫자로도").
  // 이것도 칸에만 채우고 저장은 따로 한다
  function handleAllPlusStep() {
    const step = Math.max(1, parseInt(stepQty) || 1);
    setQuantities(prev => {
      const next = { ...prev };
      for (const item of items) {
        const remaining = item.quantity - item.produced_quantity;
        if (remaining <= 0) continue;
        next[item.id] = String(Math.min(remaining, (parseInt(prev[item.id]) || 0) + step));
      }
      return next;
    });
  }

  const totalQty = items.reduce((s, i) => s + i.quantity, 0);
  const totalProduced = items.reduce((s, i) => s + i.produced_quantity, 0);
  const totalArea = Math.round(items.reduce((s, i) => s + Number(i.area_m2 || 0), 0) * 100) / 100;
  const totalInput = Object.values(quantities).reduce((s, v) => s + (parseInt(v) || 0), 0);
  const inputCount = Object.values(quantities).filter(v => parseInt(v) > 0).length;
  const progress = totalQty > 0 ? Math.round(totalProduced / totalQty * 100) : 0;
  const incompleteCount = items.filter(i => i.quantity - i.produced_quantity > 0).length;
  const labels = workOrder ? workOrderLabels(workOrder) : null;
  // 품목별 생산 날짜 · 품명 덩어리별 소계 (워드 8번 · 회의)
  const daysByItem = productionDaysByItem(logs);
  const productionDayCount = new Set(logs.map(l => l.production_date)).size;
  const blocks = blockTotals(items);
  const blockEnds = new Map(blocks.map(b => [b.endIndex, b]));
  const blockStarts = new Map(blocks.map((b, k) => [k === 0 ? 0 : blocks[k - 1].endIndex + 1, b]));
  const lineOptions = activeLines(lines).map(l => ({ value: String(l.line_number), label: l.name }));
  // 생산은 이미 만든 것을 적는다 — 오늘보다 뒤의 날짜로는 저장하지 못한다 (2026-11-27 시연, 서버도 막는다)
  const futureDate = !!productionDate && isFutureDate(productionDate, today);
  const dateNote = !productionDate ? '' : futureDate ? '오늘보다 뒤' : productionDate === today ? '오늘' : `오늘 아님 · ${relativeDayLabel(productionDate, today)}`;
  const blocked = saving || receiptNeeded || !hasInput || overCount > 0 || futureDate || !productionDate;
  const site = workOrder ? toWorkOrderSite(workOrder) : null;

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      {/*
        폰에서는 머리글이 따라다녀야 한다 — 13행을 내려가며 치다 보면
        진행률도 저장 버튼도 화면 밖으로 나가기 때문이다.
      */}
      <div className="sticky -top-4 z-20 -mx-4 -mt-4 border-b bg-background/95 px-4 py-3 backdrop-blur md:hidden">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-lg font-bold">생산실적 입력</h1>
            <p className="truncate text-sm text-muted-foreground">{workOrder?.work_order_number}</p>
          </div>
          <div className="tabular shrink-0 text-right">
            <p className="text-sm">
              <span className="font-bold">{totalProduced}/{totalQty}</span>
              <span className="text-muted-foreground"> ({progress}%)</span>
            </p>
            {totalInput > 0 && <p className="text-sm font-semibold text-brand-700">입력 {totalInput}조</p>}
          </div>
        </div>
        <Button onClick={handleSaveAll} disabled={blocked} size="lg" className="mt-3 w-full">
          {saved ? <CheckCircle /> : <Save />}
          {saving ? '저장 중…' : saved ? '저장했습니다' : `전체 저장${totalInput > 0 ? ` (${totalInput}조)` : ''}`}
        </Button>
        {saveError && (
          <p role="alert" className="mt-2 break-keep rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm font-medium text-destructive">{saveError}</p>
        )}
      </div>

      {/* PC 머리글 */}
      <div className="hidden md:block">
        <PageHeader
          back={{ href: `/work-orders/${workOrderId}`, label: '작업의뢰서로' }}
          title="생산실적 입력"
          description={<>
            {[workOrder?.work_order_number, labels?.customer, labels?.site].filter(Boolean).join(' · ')}
            {site?.site === 'outsource' && <SiteBadge value={site} withContact className="ml-2 align-middle" />}
          </>}
          // 누가 올린 발주서인지 · 연락처 — 물어볼 사람을 바로 안다 (2026-11-02 요청)
          actions={contact !== undefined && <ContactCard contact={contact} siteLabel={labels?.site} canAssign={canAssignContact} onChanged={loadContact} />}
        />
      </div>

      {mesMade && (
        <p className="break-keep rounded-lg bg-brand-50 px-4 py-2.5 text-sm text-brand-800">
          MES 생산실적으로 등록한 작업의뢰서입니다. 의뢰 수량도 MES 바코드 기준이라, 잔여보다 많이 입력하거나 기록을 늘리면 의뢰 수량이 함께 늘어납니다.
        </p>
      )}
      {loadError && (
        <p role="alert" className="break-keep rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-2.5 text-sm font-medium text-destructive">{loadError}</p>
      )}

      {/* 진행 요약 (PC) */}
      <Card className="hidden md:flex">
        <CardContent className="grid grid-cols-4 items-center gap-6">
          <Summary label="의뢰" value={totalQty} />
          <Summary label="완료" value={totalProduced} tone="success" />
          <Summary label="잔여" value={totalQty - totalProduced} tone="strong" />
          <div>
            <p className="mb-2 text-xs font-semibold text-muted-foreground">전체 진행률</p>
            <Progress value={progress} />
          </div>
        </CardContent>
      </Card>

      {/* 공통 옵션 — 폰에서는 접어 둔다 */}
      <button type="button" onClick={() => setShowOptions((v) => !v)}
        className="flex w-full items-center gap-2 rounded-lg border border-input bg-card px-4 py-3 text-sm shadow-xs md:hidden">
        <SlidersHorizontal className="h-4 w-4 text-muted-foreground" />
        <span className="tabular font-medium">
          {productionDate} · {shift === 'night' ? '야간' : '주간'} · {lineName(lines, Number(lineNumber))}
        </span>
        {productionDate !== today && (
          <span className={cn('rounded-full px-2 py-0.5 text-xs font-semibold', futureDate ? 'bg-destructive/10 text-destructive' : 'bg-warning-50 text-amber-900')}>{dateNote}</span>
        )}
        <span className="ml-auto font-semibold text-brand-700">{showOptions ? '닫기' : '변경'}</span>
      </button>

      <Card className={showOptions ? '' : 'hidden md:flex'}>
        <CardContent className="flex flex-col gap-4 sm:flex-row sm:flex-wrap sm:items-end sm:gap-8">
          <Field label="생산일자">
            <div className="flex flex-wrap items-center gap-2">
              <Input type="date" className="w-44" value={productionDate} max={today} aria-invalid={futureDate}
                onChange={e => setProductionDate(e.target.value)} />
              {dateNote && (
                <span className={cn('whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold',
                  futureDate ? 'bg-destructive/10 text-destructive' : productionDate === today ? 'bg-muted text-muted-foreground' : 'bg-warning-50 text-amber-900')}>{dateNote}</span>
              )}
            </div>
          </Field>
          <Field label="주 / 야간">
            <Segmented value={shift} onChange={setShift}
              options={[{ value: 'day', label: '주간', icon: Sun }, { value: 'night', label: '야간', icon: Moon }]} />
          </Field>
          <Field label="호기">
            <div className="flex flex-wrap items-center gap-2">
              <Segmented value={lineNumber} onChange={setLineNumber} options={lineOptions} />
              {canEditLines && (
                <Button variant="ghost" size="sm" onClick={() => setEditingLines(v => !v)} className="text-muted-foreground">
                  <Settings2 />호기 편집
                </Button>
              )}
            </div>
          </Field>
          {editingLines && (
            <LinesEditor lines={lines} storage={linesStorage} onSaved={reloadLines} onClose={() => setEditingLines(false)} />
          )}
        </CardContent>
      </Card>
      {futureDate && (
        <p role="alert" className="break-keep rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-2.5 text-sm font-medium text-destructive">
          생산일자({productionDate})가 오늘({today})보다 뒤입니다. 생산은 실제로 만든 날짜로 입력합니다 — 생산일자를 오늘이나 지난 날짜로 바꾸면 저장할 수 있습니다.
        </p>
      )}
      {rolledFrom && !futureDate && (
        <p className="break-keep rounded-lg bg-brand-50 px-4 py-2.5 text-sm text-brand-800">
          화면을 열어 둔 사이 날짜가 바뀌어 생산일자를 {rolledFrom}에서 오늘({today})로 바꿨습니다. 어제 생산분이면 생산일자를 다시 선택하세요.
        </p>
      )}
      {/* 폰 — 발주서 올린 사람 · 외주면 업체 */}
      {(contact !== undefined || site?.site === 'outsource') && (
        <div className="space-y-2 md:hidden">
          {site?.site === 'outsource' && <SiteBadge value={site} withContact />}
          {contact !== undefined && <ContactCard contact={contact} siteLabel={labels?.site} canAssign={canAssignContact} onChanged={loadContact} />}
        </div>
      )}

      {/* 수신 확인 전 — 생산 입력을 막고, 그 자리에서 누르게 한다 */}
      {receiptNeeded && (
        <div className="flex flex-col gap-3 rounded-xl border-2 border-warning/50 bg-warning-50 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="font-bold text-amber-900">수신 확인 전인 작업의뢰서입니다</p>
            <p className="mt-0.5 break-keep text-sm text-amber-900/80">
              생산관리부가 이 작업의뢰서의 수신을 확인해야 생산을 입력할 수 있습니다. 수신 확인을 누르면 확인 시각과 이름이 기록됩니다.
            </p>
          </div>
          <ReceiptButton workOrderId={workOrderId} size="lg" onDone={() => setReceiptNeeded(false)} />
        </div>
      )}

      {/* 품목별 입력 · 날짜별 생산 — 카드 맨 위 탭 */}
      <Card className="gap-0 py-0">
        <div role="tablist" aria-label="보기" className="flex gap-0.5 overflow-x-auto rounded-t-xl border-b bg-muted/30 px-1 [scrollbar-width:none] sm:gap-1 sm:px-4">
          <ViewTab active={view === 'items'} onClick={() => setView('items')} icon={ClipboardList} label="품목별 입력" count={`${items.length}품목`} />
          <ViewTab active={view === 'dates'} onClick={() => setView('dates')} icon={CalendarDays} label="날짜별 생산"
            count={productionDayCount ? `${productionDayCount}일` : undefined} />
          <Link href={`/deliveries/${workOrderId}`}
            className="ml-auto flex shrink-0 items-center gap-1.5 whitespace-nowrap px-2 py-3 text-sm font-medium text-muted-foreground hover:text-foreground">
            <Truck className="h-4 w-4" />납품 입력
          </Link>
        </div>
        {view === 'items' && (
        <CardHeader className="flex flex-col gap-3 border-b pt-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-muted-foreground">
            생산 수량을 입력한 뒤 저장하세요. <b className="text-foreground">조씩 입력</b>은 누를 때마다 남은 품목에 입력한 수량만큼 더하고,{' '}
            <b className="text-foreground">전량 입력</b>은 남은 수량을 모두 입력합니다. 입력란에만 반영되므로 확인 후 저장하세요.
          </p>
          {incompleteCount > 0 && (
            <div className="flex w-full shrink-0 flex-col gap-2 sm:w-auto sm:flex-row">
              <div className="flex w-full sm:w-auto">
                <Input aria-label="한 번에 입력할 수량" inputMode="numeric" value={stepQty} disabled={saving || receiptNeeded}
                  onChange={e => setStepQty(e.target.value.replace(/[^0-9]/g, '').slice(0, 4))}
                  onBlur={() => { if (!parseInt(stepQty)) setStepQty('1'); }}
                  className="w-14 rounded-r-none border-r-0 text-center tabular" />
                <Button variant="outline" onClick={handleAllPlusStep} disabled={saving || receiptNeeded} className="flex-1 rounded-l-none sm:flex-none">
                  <Plus />조씩 입력 (남은 {incompleteCount}건)
                </Button>
              </div>
              <Button variant="outline" onClick={handleAllComplete} disabled={saving || receiptNeeded} className="w-full sm:w-auto">
                <CheckCheck />남은 {incompleteCount}건 전량 입력
              </Button>
            </div>
          )}
        </CardHeader>
        )}

        {view === 'dates' && (
          <CardContent className="p-0">
            <ProductionByDate logs={logs} items={items} />
          </CardContent>
        )}


        {/* 폰 — 품목당 카드 한 장 */}
        <CardContent className={cn('p-3 md:hidden', view !== 'items' && 'hidden', receiptNeeded && 'pointer-events-none opacity-50')} aria-disabled={receiptNeeded}>
          <ProductionCards items={items} quantities={quantities} onChange={setQty} daysByItem={daysByItem} allowOver={mesMade}
            renderLogs={id => <ProductionLogList compact logs={logs.filter(l => l.work_order_item_id === id)} onChanged={reload} />} />
        </CardContent>

        {/*
          PC — 표. 왼쪽은 작업의뢰서 종이 그대로(No · 품명 · 규격 · 수량 · 면적 · 비고, 품명은 덩어리 첫 줄에만, 분홍 소계),
          오른쪽은 생산 점검(완료 · 잔여 · 오늘 생산). 2026-11-02 "작업의뢰서라는 좋은 표본이 있으니 그 형태를 옮기고,
          매일 몇 개 만들었는지만 점검하게" — 무엇 하나 굵게 튀지 않게 종이처럼 평범한 글자로.
        */}
        <CardContent className={cn('hidden p-0', view === 'items' && 'md:block', receiptNeeded && 'pointer-events-none opacity-50')} aria-disabled={receiptNeeded}>
          <Table className="[&_td+td]:border-l [&_th+th]:border-l">
            <TableHeader>
              <TableRow>
                <TableHead colSpan={6} className="h-8 text-center text-xs font-semibold text-muted-foreground">작업의뢰서</TableHead>
                <TableHead colSpan={3} className="h-8 bg-brand-50 text-center text-xs font-semibold text-brand-800">생산</TableHead>
              </TableRow>
              <TableRow>
                <TableHead className="w-12 text-center">No</TableHead>
                <TableHead className="w-[210px] text-center">품명</TableHead>
                <TableHead className="w-32 text-center">규격</TableHead>
                <TableHead className="w-14 text-center">수량</TableHead>
                <TableHead className="w-16 text-center">면적(M²)</TableHead>
                <TableHead className="w-[20%] text-center">비고</TableHead>
                <TableHead className="w-24 bg-brand-50 text-center">완료</TableHead>
                <TableHead className="w-16 bg-brand-50 text-center">잔여</TableHead>
                <TableHead className="w-[230px] bg-brand-50 text-center">오늘 생산</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((item, index) => {
                const days = daysByItem.get(item.id) ?? [];
                const blockEnd = blockEnds.get(index);
                const blockStart = blockStarts.get(index);
                const remaining = item.quantity - item.produced_quantity;
                const isComplete = remaining <= 0;
                const value = quantities[item.id] || '';
                const entered = parseInt(value) || 0;
                const over = !mesMade && entered > remaining;
                const editing = editItemId === item.id;
                const editButton = item.produced_quantity > 0 && (
                  <Button variant={editing ? 'secondary' : 'ghost'} size="sm" className="h-9 px-2.5"
                    onClick={() => setEditItemId(editing ? null : item.id)}>
                    {editing ? <ChevronUp /> : <Pencil />}수정
                  </Button>
                );
                return (
                  <Fragment key={item.id}>
                  <TableRow
                    className={cn(
                      isComplete && 'bg-success-50/50',
                      entered > 0 && !over && 'bg-brand-50/80'
                    )}>
                    <TableCell className="tabular text-center font-semibold text-foreground">{itemNo(item, index)}</TableCell>
                    {/* 품명 — 종이처럼 덩어리 첫 줄에만, 살짝 굵게 */}
                    <TableCell className="max-w-[220px] whitespace-normal break-keep text-[13px] font-semibold leading-snug">{blockStart ? item.product_name : ''}</TableCell>
                    <TableCell className="tabular whitespace-nowrap text-right">{sizeText(item.width_mm, item.height_mm)}</TableCell>
                    <TableCell className="tabular text-right">{item.quantity}</TableCell>
                    <TableCell className="tabular text-right">{Number(item.area_m2 || 0).toFixed(2)}</TableCell>
                    <TableCell className="whitespace-normal"><RemarkText text={item.remark} /></TableCell>
                    <TableCell className="tabular text-right">
                      <span className="inline-flex items-center justify-end gap-1.5">
                        {/* 생산한 날 — 작은 달력만 (마우스를 올리면 날짜별 수량, 누르면 이 품목 기록이 펼쳐진다) */}
                        {days.length > 0 && (
                          <button type="button" onClick={() => setEditItemId(editing ? null : item.id)}
                            title={`생산일 ${days.length}일\n` + days.map(d => `${d.date}  ${d.quantity}조`).join('\n')}
                            aria-label={`생산일 ${days.length}일 보기`}
                            className="rounded p-0.5 text-muted-foreground/70 hover:bg-muted hover:text-brand-800">
                            <CalendarDays className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {item.produced_quantity}
                      </span>
                    </TableCell>
                    <TableCell className="tabular text-right font-semibold">
                      {isComplete
                        ? <span className="inline-flex items-center gap-0.5 text-xs font-semibold text-success"><CheckCircle className="h-3.5 w-3.5" />완료</span>
                        : remaining}
                    </TableCell>
                    <TableCell className="py-1.5">
                      {isComplete && editButton}
                      {!isComplete && (
                        <div className="flex items-center gap-1.5">
                          {/* 옆의 작은 + · − 로 한 장씩 (2026-10-30 피드백) */}
                          <QtyStepper size="sm" value={value} onChange={v => setQty(item.id, v)} invalid={over} highlight={entered > 0} />
                          <Button variant="outline" size="sm" className="h-9" onClick={() => setQty(item.id, String(remaining))}>
                            전량
                          </Button>
                          {editButton}
                        </div>
                      )}
                      {over && <p className="mt-1 text-xs font-medium text-destructive">잔여 {remaining}조보다 많습니다</p>}
                    </TableCell>
                  </TableRow>
                  {editing && (
                    <TableRow className="hover:bg-transparent">
                      <TableCell colSpan={9} className="border-l-4 border-l-brand-600 bg-brand-50/40 p-0 whitespace-normal">
                        <ProductionLogList compact logs={logs.filter(l => l.work_order_item_id === item.id)} onChanged={reload} />
                      </TableCell>
                    </TableRow>
                  )}
                  {/* 덩어리 끝 소계 — 종이처럼 분홍 줄 */}
                  {blockEnd && (
                    <TableRow className="bg-destructive/[0.07] text-[13px] hover:bg-destructive/[0.07]">
                      <TableCell className="text-center font-semibold">소계</TableCell>
                      <TableCell />
                      <TableCell />
                      <TableCell className="tabular text-right font-semibold">{blockEnd.quantity}</TableCell>
                      <TableCell className="tabular text-right font-semibold">{blockEnd.area_m2.toFixed(2)}</TableCell>
                      <TableCell />
                      <TableCell className="tabular text-right font-semibold">{blockEnd.produced}</TableCell>
                      <TableCell className="tabular text-right font-semibold">{blockEnd.quantity - blockEnd.produced}</TableCell>
                      <TableCell />
                    </TableRow>
                  )}
                  </Fragment>
                );
              })}
              {items.length > 0 && (
                <TableRow className="bg-brand-50/70 font-bold hover:bg-brand-50/70">
                  <TableCell className="text-center">합계</TableCell>
                  <TableCell className="text-[13px] font-normal text-muted-foreground">{items.length}품목</TableCell>
                  <TableCell />
                  <TableCell className="tabular text-right">{totalQty}</TableCell>
                  <TableCell className="tabular text-right">{totalArea.toFixed(2)}</TableCell>
                  <TableCell />
                  <TableCell className="tabular text-right">{totalProduced}</TableCell>
                  <TableCell className="tabular text-right">{totalQty - totalProduced}</TableCell>
                  <TableCell />
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {/* PC — 저장 막대. 표가 길어도 화면 아래에 붙어 있다 */}
      <div className={cn('sticky bottom-0 z-10 hidden pb-1', (view === 'items' || hasInput) && 'md:block')}>
        <div className="flex items-center justify-between gap-4 rounded-xl border bg-card/95 px-5 py-3.5 shadow-lg backdrop-blur">
          <div className="text-sm">
            {saved ? (
              <span className="flex items-center gap-1.5 font-semibold text-success">
                <CheckCircle className="h-4 w-4" />저장했습니다
              </span>
            ) : overCount > 0 ? (
              <span className="font-semibold text-destructive">잔여보다 많이 입력한 품목이 {overCount}건 있습니다. 수정한 뒤 저장하세요.</span>
            ) : saveError ? (
              // 저장 실패는 폰 머리글에만 보였다 — PC 에서는 칸에 수량만 남고 이유가 안 보였다 (2026-11-10 점검)
              <span role="alert" className="break-keep font-semibold text-destructive">{saveError}</span>
            ) : totalInput > 0 ? (
              <span>
                이번 입력 <b className="tabular text-lg text-brand-800">{totalInput}</b>조
                <span className="text-muted-foreground"> · {inputCount}개 품목</span>
              </span>
            ) : (
              <span className="text-muted-foreground">생산량을 입력하면 저장할 수 있습니다</span>
            )}
          </div>
          <Button size="lg" onClick={handleSaveAll} disabled={blocked} className="min-w-44">
            <Save />{saving ? '저장 중…' : '전체 저장'}
          </Button>
        </div>
      </div>

    </div>
  );
}

/** 카드 맨 위 탭 한 칸 — 고른 탭은 굵은 글씨와 밑줄 */
function ViewTab({ active, onClick, icon: Icon, label, count }: {
  active: boolean; onClick: () => void; icon: React.ElementType; label: string; count?: string;
}) {
  return (
    <button type="button" role="tab" aria-selected={active} onClick={onClick}
      className={cn('relative flex shrink-0 items-center gap-1.5 whitespace-nowrap px-2.5 py-3.5 text-sm font-semibold transition-colors sm:gap-2 sm:px-3 sm:text-[15px]',
        active ? 'text-foreground after:absolute after:inset-x-2 after:bottom-0 after:h-[3px] after:rounded-full after:bg-brand-800'
          : 'text-muted-foreground hover:text-foreground')}>
      <Icon className={cn('h-4 w-4', active ? 'text-brand-800' : '')} />
      {label}
      {count && (
        <span className={cn('tabular hidden whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold sm:inline-block',
          active ? 'bg-brand-50 text-brand-800' : 'bg-muted text-muted-foreground')}>{count}</span>
      )}
    </button>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <p className="text-xs font-semibold text-muted-foreground">{label}</p>
      {children}
    </div>
  );
}

function Summary({ label, value, tone }: { label: string; value: number; tone?: 'success' | 'strong' }) {
  return (
    <div>
      <p className="text-xs font-semibold text-muted-foreground">{label}</p>
      <p className={cn('tabular mt-1 text-2xl font-bold tracking-tight',
        tone === 'success' ? 'text-success' : tone === 'strong' ? 'text-brand-800' : 'text-foreground')}>
        {value}<span className="ml-0.5 text-sm font-medium text-muted-foreground">조</span>
      </p>
    </div>
  );
}
