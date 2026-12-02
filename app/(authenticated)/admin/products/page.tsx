'use client';

import { useState, useEffect, useMemo } from 'react';
import { createClient } from '@/lib/supabase/client';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import PageHeader from '@/components/layout/PageHeader';
import { Plus, Pencil, Trash2, Save, X, Search, ChevronLeft, ChevronRight } from 'lucide-react';
import { customerDeleteText, masterResultError } from '@/lib/master-data';

const PAGE_SIZE = 15;

function useFilteredPagination<T>(items: T[], searchFn: (item: T, query: string) => boolean) {
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);

  const filtered = useMemo(() => {
    if (!search) return items;
    return items.filter(item => searchFn(item, search.toLowerCase()));
  }, [items, search]);

  const totalPages = Math.ceil(filtered.length / PAGE_SIZE);
  const paged = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  // 검색 변경 시 1페이지로
  useEffect(() => { setPage(1); }, [search]);

  return { search, setSearch, page, setPage, filtered, paged, totalPages };
}

function ClientPagination({ page, totalPages, totalCount, onPageChange }: {
  page: number; totalPages: number; totalCount: number; onPageChange: (p: number) => void;
}) {
  if (totalPages <= 1) return null;
  return (
    <div className="flex items-center justify-between pt-3 px-1">
      <span className="text-sm text-muted-foreground">{totalCount}건 중 {(page-1)*PAGE_SIZE+1}~{Math.min(page*PAGE_SIZE, totalCount)}</span>
      <div className="flex items-center gap-1">
        <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => onPageChange(page - 1)}><ChevronLeft /></Button>
        <span className="tabular px-2 text-sm font-semibold">{page}/{totalPages}</span>
        <Button variant="outline" size="sm" disabled={page >= totalPages} onClick={() => onPageChange(page + 1)}><ChevronRight /></Button>
      </div>
    </div>
  );
}

interface Product {
  id: string; product_code: string; display_name: string; erp_name: string;
  thickness_mm: number; outer_glass: string; spacer: string; gas: string;
  inner_glass: string; lamination_type: string; is_active: boolean;
}
interface Customer { id: string; name: string; short_name: string; contact_info: string; is_active: boolean; }
interface Site { id: string; customer_id: string; site_name: string; address: string; region_sido: string; region_sigungu: string; is_active: boolean; }
interface RawGlass { id: string; glass_type: string; width_mm: number; height_mm: number; area_m2: number; is_active: boolean; }

export default function MasterPage() {
  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <PageHeader title="마스터 관리" description="품명 · 거래처 · 현장 · 원판 기준 정보를 관리합니다." />
      <Tabs defaultValue="products">
        <TabsList>
          <TabsTrigger value="products">품명</TabsTrigger>
          <TabsTrigger value="customers">거래처</TabsTrigger>
          <TabsTrigger value="sites">현장</TabsTrigger>
          <TabsTrigger value="glass">원판</TabsTrigger>
        </TabsList>
        <TabsContent value="products"><ProductsTab /></TabsContent>
        <TabsContent value="customers"><CustomersTab /></TabsContent>
        <TabsContent value="sites"><SitesTab /></TabsContent>
        <TabsContent value="glass"><RawGlassTab /></TabsContent>
      </Tabs>
    </div>
  );
}

// ============ 품명 마스터 ============
function ProductsTab() {
  const supabase = createClient();
  const [items, setItems] = useState<Product[]>([]);
  const [editing, setEditing] = useState<Partial<Product> | null>(null);
  const [saving, setSaving] = useState(false);
  const { search, setSearch, page, setPage, paged, filtered, totalPages } = useFilteredPagination(items,
    (p, q) => p.display_name.toLowerCase().includes(q) || p.product_code.toLowerCase().includes(q) || p.erp_name.toLowerCase().includes(q)
  );

  useEffect(() => { load(); }, []);
  async function load() {
    const { data } = await supabase.from('dgflow_products').select('*').order('display_name');
    setItems(data || []);
  }

  // 저장 · 삭제가 DB 에서 거절돼도(제품코드 중복 등) 창이 닫히고 아무 말이 없었다 — 결과를 보고 알린다 (2026-11-10 점검)
  // 저장 버튼을 빠르게 두 번 누르면 같은 줄이 두 번 들어갔다 — 저장하는 동안 잠근다 (2026-11-16 점검 P20)
  async function handleSave() {
    if (!editing || saving) return;
    setSaving(true);
    try { await save(); } finally { setSaving(false); }
  }
  async function save() {
    if (!editing) return;
    const res = editing.id
      ? await supabase.from('dgflow_products').update(editing).eq('id', editing.id).select('id')
      : await supabase.from('dgflow_products').insert(editing).select('id');
    const err = masterResultError(res, '저장', `제품코드 "${editing.product_code ?? ''}" 가 이미 있습니다. 다른 코드를 입력하세요.`);
    if (err) { alert(err); return; }
    setEditing(null);
    load();
  }

  async function handleDelete(p: Product) {
    if (!confirm(`"${p.display_name}" 품명을 삭제하시겠습니까?`)) return;
    const err = masterResultError(await supabase.from('dgflow_products').delete().eq('id', p.id).select('id'), '삭제');
    if (err) { alert(err); return; }
    load();
  }

  return (
    <Card>
      <CardHeader className="space-y-3">
        <div className="flex items-center justify-between">
          <CardTitle className="text-lg">품명 마스터 ({items.length}건)</CardTitle>
          <Button size="sm" onClick={() => setEditing({ product_code: '', display_name: '', erp_name: '', thickness_mm: 0, outer_glass: '', spacer: '', gas: '', inner_glass: '', is_active: true })}>
            <Plus />추가
          </Button>
        </div>
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input className="pl-9" placeholder="품명, 제품코드, ERP명 검색..." value={search} onChange={e => setSearch(e.target.value)} />
        </div>
      </CardHeader>
      <CardContent>
        {editing && (
          <div className="mb-5 grid grid-cols-1 gap-4 rounded-xl border border-brand-600/30 bg-brand-50/60 p-5 sm:grid-cols-2 lg:grid-cols-4">
            <div><Label className="mb-1.5 text-[13px] font-semibold">제품코드</Label><Input value={editing.product_code || ''} onChange={e => setEditing({ ...editing, product_code: e.target.value })} /></div>
            <div><Label className="mb-1.5 text-[13px] font-semibold">표시명</Label><Input value={editing.display_name || ''} onChange={e => setEditing({ ...editing, display_name: e.target.value })} /></div>
            <div><Label className="mb-1.5 text-[13px] font-semibold">ERP명</Label><Input value={editing.erp_name || ''} onChange={e => setEditing({ ...editing, erp_name: e.target.value })} /></div>
            <div><Label className="mb-1.5 text-[13px] font-semibold">두께(mm)</Label><Input type="number" value={editing.thickness_mm || ''} onChange={e => setEditing({ ...editing, thickness_mm: Number(e.target.value) })} /></div>
            <div><Label className="mb-1.5 text-[13px] font-semibold">외판유리</Label><Input value={editing.outer_glass || ''} onChange={e => setEditing({ ...editing, outer_glass: e.target.value })} /></div>
            <div><Label className="mb-1.5 text-[13px] font-semibold">간봉</Label><Input value={editing.spacer || ''} onChange={e => setEditing({ ...editing, spacer: e.target.value })} /></div>
            <div><Label className="mb-1.5 text-[13px] font-semibold">가스</Label><Input value={editing.gas || ''} onChange={e => setEditing({ ...editing, gas: e.target.value })} /></div>
            <div><Label className="mb-1.5 text-[13px] font-semibold">내판유리</Label><Input value={editing.inner_glass || ''} onChange={e => setEditing({ ...editing, inner_glass: e.target.value })} /></div>
            <div className="flex gap-2 sm:col-span-2 lg:col-span-4">
              <Button onClick={handleSave} disabled={saving}><Save />{saving ? '저장 중…' : editing.id ? '수정' : '저장'}</Button>
              <Button variant="outline" onClick={() => setEditing(null)}><X />취소</Button>
            </div>
          </div>
        )}
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>제품코드</TableHead>
              <TableHead>표시명</TableHead>
              <TableHead>ERP명</TableHead>
              <TableHead className="text-right">두께</TableHead>
              <TableHead>외판</TableHead>
              <TableHead>간봉</TableHead>
              <TableHead>가스</TableHead>
              <TableHead>내판</TableHead>
              <TableHead></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {paged.map(p => (
              <TableRow key={p.id}>
                <TableCell className="text-xs font-mono">{p.product_code}</TableCell>
                <TableCell className="min-w-48 whitespace-normal font-medium">{p.display_name}</TableCell>
                <TableCell className="min-w-48 whitespace-normal text-sm">{p.erp_name}</TableCell>
                <TableCell className="text-right">{p.thickness_mm}</TableCell>
                <TableCell className="text-xs">{p.outer_glass}</TableCell>
                <TableCell className="text-xs">{p.spacer}</TableCell>
                <TableCell className="text-xs">{p.gas || '-'}</TableCell>
                <TableCell className="text-xs">{p.inner_glass}</TableCell>
                <TableCell>
                  <div className="flex justify-end gap-1.5">
                    <Button variant="outline" size="icon-sm" title="수정" onClick={() => setEditing(p)}><Pencil /></Button>
                    <Button variant="destructive" size="icon-sm" title="삭제" onClick={() => handleDelete(p)}><Trash2 /></Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <ClientPagination page={page} totalPages={totalPages} totalCount={filtered.length} onPageChange={setPage} />
      </CardContent>
    </Card>
  );
}

// ============ 거래처 마스터 ============
function CustomersTab() {
  const supabase = createClient();
  const [items, setItems] = useState<Customer[]>([]);
  const [editing, setEditing] = useState<Partial<Customer> | null>(null);
  const [saving, setSaving] = useState(false);
  const { search, setSearch, page, setPage, paged, filtered, totalPages } = useFilteredPagination(items,
    (c, q) => c.name.toLowerCase().includes(q) || (c.short_name || '').toLowerCase().includes(q)
  );

  useEffect(() => { load(); }, []);
  async function load() {
    const { data } = await supabase.from('dgflow_customers').select('*').order('name');
    setItems(data || []);
  }

  // 저장 버튼을 빠르게 두 번 누르면 같은 줄이 두 번 들어갔다 — 저장하는 동안 잠근다 (2026-11-16 점검 P20)
  async function handleSave() {
    if (!editing || saving) return;
    setSaving(true);
    try { await save(); } finally { setSaving(false); }
  }
  async function save() {
    if (!editing) return;
    const res = editing.id
      ? await supabase.from('dgflow_customers').update(editing).eq('id', editing.id).select('id')
      : await supabase.from('dgflow_customers').insert(editing).select('id');
    const err = masterResultError(res, '저장');
    if (err) { alert(err); return; }
    setEditing(null);
    load();
  }

  // 거래처를 지우면 그 거래처의 현장이 함께 지워진다(ON DELETE CASCADE) — 몇 곳인지 먼저 세어 알린다 (2026-11-10 점검)
  async function handleDelete(c: Customer) {
    const { data: sites, count, error } = await supabase
      .from('dgflow_sites').select('site_name', { count: 'exact' }).eq('customer_id', c.id).order('site_name').limit(5);
    if (error) { alert(`이 거래처의 현장을 확인하지 못해 삭제하지 않았습니다: ${error.message}`); return; }
    if (!confirm(customerDeleteText(c.name, count ?? 0, (sites ?? []).map(s => s.site_name as string)))) return;
    const err = masterResultError(await supabase.from('dgflow_customers').delete().eq('id', c.id).select('id'), '삭제');
    if (err) { alert(err); return; }
    load();
  }

  return (
    <Card>
      <CardHeader className="space-y-3">
        <div className="flex items-center justify-between">
          <CardTitle className="text-lg">거래처 ({items.length}건)</CardTitle>
          <Button size="sm" onClick={() => setEditing({ name: '', short_name: '', contact_info: '', is_active: true })}>
            <Plus />추가
          </Button>
        </div>
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input className="pl-9" placeholder="거래처명, 약칭 검색..." value={search} onChange={e => setSearch(e.target.value)} />
        </div>
      </CardHeader>
      <CardContent>
        {editing && (
          <div className="mb-5 grid grid-cols-1 gap-4 rounded-xl border border-brand-600/30 bg-brand-50/60 p-5 sm:grid-cols-3">
            <div><Label className="mb-1.5 text-[13px] font-semibold">거래처명</Label><Input value={editing.name || ''} onChange={e => setEditing({ ...editing, name: e.target.value })} /></div>
            <div><Label className="mb-1.5 text-[13px] font-semibold">약칭</Label><Input value={editing.short_name || ''} onChange={e => setEditing({ ...editing, short_name: e.target.value })} /></div>
            <div><Label className="mb-1.5 text-[13px] font-semibold">연락처</Label><Input value={editing.contact_info || ''} onChange={e => setEditing({ ...editing, contact_info: e.target.value })} /></div>
            <div className="flex gap-2 sm:col-span-3">
              <Button onClick={handleSave} disabled={saving}><Save />{saving ? '저장 중…' : editing.id ? '수정' : '저장'}</Button>
              <Button variant="outline" onClick={() => setEditing(null)}><X />취소</Button>
            </div>
          </div>
        )}
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>거래처명</TableHead>
              <TableHead>약칭</TableHead>
              <TableHead>연락처</TableHead>
              <TableHead></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {paged.map(c => (
              <TableRow key={c.id}>
                <TableCell className="font-medium">{c.name}</TableCell>
                <TableCell>{c.short_name}</TableCell>
                <TableCell className="text-sm">{c.contact_info || '-'}</TableCell>
                <TableCell>
                  <div className="flex justify-end gap-1.5">
                    <Button variant="outline" size="icon-sm" title="수정" onClick={() => setEditing(c)}><Pencil /></Button>
                    <Button variant="destructive" size="icon-sm" title="삭제" onClick={() => handleDelete(c)}><Trash2 /></Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <ClientPagination page={page} totalPages={totalPages} totalCount={filtered.length} onPageChange={setPage} />
      </CardContent>
    </Card>
  );
}

// ============ 현장 마스터 ============
function SitesTab() {
  const supabase = createClient();
  const [items, setItems] = useState<(Site & { customer?: { name: string } })[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [editing, setEditing] = useState<Partial<Site> | null>(null);
  const [saving, setSaving] = useState(false);
  const { search, setSearch, page, setPage, paged, filtered, totalPages } = useFilteredPagination(items,
    (s, q) => s.site_name.toLowerCase().includes(q) || (s.customer as { name: string })?.name?.toLowerCase()?.includes(q) || (s.region_sido || '').toLowerCase().includes(q)
  );

  useEffect(() => { load(); }, []);
  async function load() {
    const { data } = await supabase.from('dgflow_sites').select('*, customer:dgflow_customers(name)').order('site_name');
    setItems(data || []);
    const { data: custs } = await supabase.from('dgflow_customers').select('id, name, short_name').order('name');
    setCustomers((custs || []) as Customer[]);
  }

  // 저장 버튼을 빠르게 두 번 누르면 같은 줄이 두 번 들어갔다 — 저장하는 동안 잠근다 (2026-11-16 점검 P20)
  async function handleSave() {
    if (!editing || saving) return;
    setSaving(true);
    try { await save(); } finally { setSaving(false); }
  }
  async function save() {
    if (!editing) return;
    // 목록은 거래처 이름(customer)을 붙여 읽는다 — 그 칸까지 보내면 표에 없는 열이라 DB 가 거절하고
    // 오류도 안 보여 "수정했는데 그대로" 가 됐다 (2026-11-10 전체 점검)
    const { customer: _customer, ...row } = editing as Site & { customer?: unknown };
    if (!row.customer_id) { alert('거래처를 선택하세요.'); return; }
    const res = editing.id
      ? await supabase.from('dgflow_sites').update(row).eq('id', editing.id).select('id')
      : await supabase.from('dgflow_sites').insert(row).select('id');
    const err = masterResultError(res, '저장');
    if (err) { alert(err); return; }
    setEditing(null);
    load();
  }

  async function handleDelete(s: Site) {
    if (!confirm(`"${s.site_name}" 현장을 삭제하시겠습니까?`)) return;
    const err = masterResultError(await supabase.from('dgflow_sites').delete().eq('id', s.id).select('id'), '삭제');
    if (err) { alert(err); return; }
    load();
  }

  return (
    <Card>
      <CardHeader className="space-y-3">
        <div className="flex items-center justify-between">
          <CardTitle className="text-lg">현장 ({items.length}건)</CardTitle>
          <Button size="sm" onClick={() => setEditing({ customer_id: '', site_name: '', address: '', region_sido: '', region_sigungu: '', is_active: true })}>
            <Plus />추가
          </Button>
        </div>
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input className="pl-9" placeholder="현장명, 거래처, 지역 검색..." value={search} onChange={e => setSearch(e.target.value)} />
        </div>
      </CardHeader>
      <CardContent>
        {editing && (
          <div className="mb-5 grid grid-cols-1 gap-4 rounded-xl border border-brand-600/30 bg-brand-50/60 p-5 sm:grid-cols-3">
            <div>
              <Label className="mb-1.5 text-[13px] font-semibold">거래처</Label>
              <select className="h-10 w-full rounded-lg border border-input bg-card px-3 text-sm shadow-xs" value={editing.customer_id || ''} onChange={e => setEditing({ ...editing, customer_id: e.target.value })}>
                <option value="">선택</option>
                {customers.map(c => <option key={c.id} value={c.id}>{c.short_name || c.name}</option>)}
              </select>
            </div>
            <div><Label className="mb-1.5 text-[13px] font-semibold">현장명</Label><Input value={editing.site_name || ''} onChange={e => setEditing({ ...editing, site_name: e.target.value })} /></div>
            <div><Label className="mb-1.5 text-[13px] font-semibold">주소</Label><Input value={editing.address || ''} onChange={e => setEditing({ ...editing, address: e.target.value })} /></div>
            <div><Label className="mb-1.5 text-[13px] font-semibold">시/도</Label><Input value={editing.region_sido || ''} onChange={e => setEditing({ ...editing, region_sido: e.target.value })} /></div>
            <div><Label className="mb-1.5 text-[13px] font-semibold">시/군/구</Label><Input value={editing.region_sigungu || ''} onChange={e => setEditing({ ...editing, region_sigungu: e.target.value })} /></div>
            <div className="flex items-end gap-2">
              <Button onClick={handleSave} disabled={saving}><Save />{saving ? '저장 중…' : editing.id ? '수정' : '저장'}</Button>
              <Button variant="outline" onClick={() => setEditing(null)}><X />취소</Button>
            </div>
          </div>
        )}
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>거래처</TableHead>
              <TableHead>현장명</TableHead>
              <TableHead>주소</TableHead>
              <TableHead>시/도</TableHead>
              <TableHead></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {paged.map(s => (
              <TableRow key={s.id}>
                <TableCell className="text-sm">{(s.customer as { name: string })?.name}</TableCell>
                <TableCell className="font-medium">{s.site_name}</TableCell>
                <TableCell className="text-sm max-w-[200px] truncate">{s.address || '-'}</TableCell>
                <TableCell className="text-sm">{s.region_sido || '-'}</TableCell>
                <TableCell>
                  <div className="flex justify-end gap-1.5">
                    <Button variant="outline" size="icon-sm" title="수정" onClick={() => setEditing(s)}><Pencil /></Button>
                    <Button variant="destructive" size="icon-sm" title="삭제" onClick={() => handleDelete(s)}><Trash2 /></Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <ClientPagination page={page} totalPages={totalPages} totalCount={filtered.length} onPageChange={setPage} />
      </CardContent>
    </Card>
  );
}

// ============ 원판 마스터 ============
function RawGlassTab() {
  const supabase = createClient();
  const [items, setItems] = useState<RawGlass[]>([]);
  const [editing, setEditing] = useState<Partial<RawGlass> | null>(null);
  const [saving, setSaving] = useState(false);
  const { search, setSearch, page, setPage, paged, filtered, totalPages } = useFilteredPagination(items,
    (g, q) => g.glass_type.toLowerCase().includes(q)
  );

  useEffect(() => { load(); }, []);
  async function load() {
    const { data } = await supabase.from('dgflow_raw_glasses').select('*').order('glass_type');
    setItems(data || []);
  }

  // 저장 버튼을 빠르게 두 번 누르면 같은 줄이 두 번 들어갔다 — 저장하는 동안 잠근다 (2026-11-16 점검 P20)
  async function handleSave() {
    if (!editing || saving) return;
    setSaving(true);
    try { await save(); } finally { setSaving(false); }
  }
  async function save() {
    if (!editing) return;
    const { area_m2, ...rest } = editing as RawGlass;
    const res = editing.id
      ? await supabase.from('dgflow_raw_glasses').update(rest).eq('id', editing.id).select('id')
      : await supabase.from('dgflow_raw_glasses').insert(rest).select('id');
    const err = masterResultError(res, '저장');
    if (err) { alert(err); return; }
    setEditing(null);
    load();
  }

  async function handleDelete(g: RawGlass) {
    if (!confirm(`"${g.glass_type}" 원판을 삭제하시겠습니까?`)) return;
    const err = masterResultError(await supabase.from('dgflow_raw_glasses').delete().eq('id', g.id).select('id'), '삭제');
    if (err) { alert(err); return; }
    load();
  }

  return (
    <Card>
      <CardHeader className="space-y-3">
        <div className="flex items-center justify-between">
          <CardTitle className="text-lg">원판 ({items.length}건)</CardTitle>
          <Button size="sm" onClick={() => setEditing({ glass_type: '', width_mm: 0, height_mm: 0, is_active: true })}>
            <Plus />추가
          </Button>
        </div>
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input className="pl-9" placeholder="원판 유형 검색..." value={search} onChange={e => setSearch(e.target.value)} />
        </div>
      </CardHeader>
      <CardContent>
        {editing && (
          <div className="mb-5 grid grid-cols-1 gap-4 rounded-xl border border-brand-600/30 bg-brand-50/60 p-5 sm:grid-cols-2 lg:grid-cols-4">
            <div><Label className="mb-1.5 text-[13px] font-semibold">원판 유형</Label><Input value={editing.glass_type || ''} onChange={e => setEditing({ ...editing, glass_type: e.target.value })} /></div>
            <div><Label className="mb-1.5 text-[13px] font-semibold">가로(mm)</Label><Input type="number" value={editing.width_mm || ''} onChange={e => setEditing({ ...editing, width_mm: Number(e.target.value) })} /></div>
            <div><Label className="mb-1.5 text-[13px] font-semibold">세로(mm)</Label><Input type="number" value={editing.height_mm || ''} onChange={e => setEditing({ ...editing, height_mm: Number(e.target.value) })} /></div>
            <div className="flex items-end gap-2">
              <Button onClick={handleSave} disabled={saving}><Save />{saving ? '저장 중…' : editing.id ? '수정' : '저장'}</Button>
              <Button variant="outline" onClick={() => setEditing(null)}><X />취소</Button>
            </div>
          </div>
        )}
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>유형</TableHead>
              <TableHead className="text-right">가로(mm)</TableHead>
              <TableHead className="text-right">세로(mm)</TableHead>
              <TableHead className="text-right">면적(M²)</TableHead>
              <TableHead></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {paged.map(g => (
              <TableRow key={g.id}>
                <TableCell className="font-medium">{g.glass_type}</TableCell>
                <TableCell className="text-right">{g.width_mm}</TableCell>
                <TableCell className="text-right">{g.height_mm}</TableCell>
                <TableCell className="text-right">{Number(g.area_m2).toFixed(4)}</TableCell>
                <TableCell>
                  <div className="flex justify-end gap-1.5">
                    <Button variant="outline" size="icon-sm" title="수정" onClick={() => setEditing(g)}><Pencil /></Button>
                    <Button variant="destructive" size="icon-sm" title="삭제" onClick={() => handleDelete(g)}><Trash2 /></Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <ClientPagination page={page} totalPages={totalPages} totalCount={filtered.length} onPageChange={setPage} />
      </CardContent>
    </Card>
  );
}
