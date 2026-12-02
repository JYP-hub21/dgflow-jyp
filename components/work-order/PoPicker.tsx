'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Sparkles } from 'lucide-react';
import NativeSelect from '@/components/ui/native-select';
import { autoPickPo, siteScore } from '@/lib/purchase-order/manual';

interface PoOption {
  id: string; intake_number: string; site_name: string | null; customer_name: string | null;
  creator_name: string; created_at: string;
  /** 지금 붙은 작업의뢰서를 다 만든 발주서 — 의뢰서가 더 나오면 여기에 이어 붙인다 */
  done?: boolean;
  packages_total?: number; packages_linked?: number;
}

/**
 * "어느 발주서에서 나온 건가요? (선택)" — 작업의뢰서를 등록하면서 발주서를 고른다 (2026-11-02).
 * 고르면 저장할 때 그 발주서에 붙는다: 발주서에 진행률이 보이고, 생산 화면에 발주서 올린 사람이 뜬다.
 * 현장명 · 거래처가 닮은 발주서를 위로 올린다.
 * 현장명이 같은 발주서가 딱 하나뿐이면 저절로 골라 둔다(2026-11-27, `autoPickPo`) — 사람이 한 번이라도 직접 고르면
 * 그 뒤로는 손대지 않는다. 애매하면 고르지 않고 '선택' 버튼으로 권하기만 한다.
 */
export default function PoPicker({ value, onChange, siteHint, customerHint }: {
  value: string;
  onChange: (id: string) => void;
  siteHint?: string;
  customerHint?: string;
}) {
  const [options, setOptions] = useState<PoOption[] | null>(null);
  useEffect(() => {
    fetch('/api/purchase-orders/options').then(r => (r.ok ? r.json() : null))
      .then(j => setOptions(j?.options ?? [])).catch(() => setOptions([]));
  }, []);

  const ranked = useMemo(() => (options ?? [])
    .map(o => ({ o, score: Math.max(siteScore(siteHint, o.site_name), 0.6 * siteScore(customerHint, o.customer_name)) }))
    .sort((a, b) => b.score - a.score || b.o.created_at.localeCompare(a.o.created_at)), [options, siteHint, customerHint]);
  const best = ranked[0] && ranked[0].score >= 0.5 ? ranked[0].o : null;

  // 저절로 고르기 — 사람이 직접 고르기 전까지만. 현장명을 고쳐 더는 확실하지 않으면 저절로 고른 것을 거둔다.
  const touched = useRef(false);
  const [autoId, setAutoId] = useState<string | null>(null);
  const confident = useMemo(() => (options ? autoPickPo(options, siteHint, customerHint) : null), [options, siteHint, customerHint]);
  useEffect(() => {
    if (touched.current) return;
    if (confident && value !== confident) { onChange(confident); setAutoId(confident); }
    else if (!confident && autoId && value === autoId) { onChange(''); setAutoId(null); }
  }, [confident, value, autoId, onChange]);
  const autoPicked = !!value && value === autoId;
  const picked = ranked.find(r => r.o.id === value)?.o;

  return (
    <div className="space-y-1.5">
      <NativeSelect className="w-full sm:max-w-xl" value={value}
        onChange={e => { touched.current = true; onChange(e.target.value); }} aria-label="발주서">
        <option value="">{options ? '선택 안 함 (발주서 없이 등록)' : '발주서 불러오는 중…'}</option>
        {ranked.map(({ o, score }) => (
          <option key={o.id} value={o.id}>
            {score >= 0.5 ? '★ ' : ''}{o.intake_number} · {o.site_name || o.customer_name || '현장명 없음'} · {o.creator_name}
            {o.packages_linked ? ` · 작업의뢰서 ${o.packages_linked}장 연결됨` : ''}{o.done ? ' (생산 완료)' : ''}
          </option>
        ))}
      </NativeSelect>
      {autoPicked && picked && (
        <p className="inline-flex items-center gap-1 rounded-md bg-brand-50 px-2 py-1 text-sm font-medium text-brand-800">
          <Sparkles className="h-3.5 w-3.5" />현장명이 같은 발주서 {picked.intake_number}를 자동으로 선택했습니다. 다른 발주서이면 바꾸십시오.
        </p>
      )}
      {!value && best && (
        <button type="button" onClick={() => { touched.current = true; onChange(best.id); }}
          className="inline-flex items-center gap-1 rounded-md bg-brand-50 px-2 py-1 text-sm font-medium text-brand-800 hover:bg-brand-100">
          <Sparkles className="h-3.5 w-3.5" />현장명이 유사한 발주서: {best.intake_number} · {best.site_name || best.customer_name} — 선택
        </button>
      )}
      <p className="text-xs text-muted-foreground">
        공사 담당자가 등록한 발주서로 발행된 작업의뢰서라면 선택하세요. 해당 발주서에 생산 진행률이 표시되고, 생산 화면에 발주서 등록자가 표시됩니다.
        한 발주서에서 작업의뢰서가 여러 장 나오면 장마다 같은 발주서를 선택하세요 — 모두 그 발주서에 이어집니다.
      </p>
    </div>
  );
}
