/**
 * 작업의뢰서 등록 — 화면에서 고른 발주서에 작업의뢰서를 붙인다.
 *
 * 새로 등록했을 때와, 같은 의뢰번호가 이미 있어 수정으로 넘어갔을 때 둘 다 이것을 부른다.
 * 2026-12-22: 계획 파일로 의뢰서가 먼저 들어와 있으면 등록이 늘 수정으로 넘어가는데, 그때 고른 발주서 연결은 경고만 뜨고 버려졌다.
 *  - 발주 건의 포장에서 왔으면 그 포장에 (/api/purchase-orders/link)
 *  - 아니면 발주서에 — 우리 변환기로 만든 포장 중 규격이 맞는 곳, 없으면 발주서에 바로 (/api/purchase-orders/[id]/direct-link)
 *  - 이미 다른 발주서에 붙은 의뢰서는 서버가 409 로 막는다 — 쉬운 말로 알린다
 */
export interface PoLinkRequest {
  poId: string;
  workOrderId: string;
  workOrderNumber: string;
  /** 발주 건 화면의 포장에서 왔을 때 그 포장 */
  pkg?: { id: string; label: string; intakeNumber: string } | null;
}

export interface PoLinkNotice {
  kind: 'success' | 'warning' | 'error' | 'info';
  text: string;
}

type Fetcher = (input: string, init?: RequestInit) => Promise<Pick<Response, 'ok' | 'status' | 'json'>>;

const post = (body: unknown): RequestInit => ({
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

/** 고른 발주서에 붙이고, 화면에 띄울 알림 한 줄을 돌려준다 */
export async function linkWorkOrderToPo(req: PoLinkRequest, fetcher: Fetcher = fetch): Promise<PoLinkNotice> {
  const { poId, workOrderId, workOrderNumber, pkg } = req;
  try {
    if (pkg) {
      const res = await fetcher('/api/purchase-orders/link', post({ package_id: pkg.id, work_order_id: workOrderId }));
      const j = await res.json().catch(() => ({}));
      // 이 포장이 아닌 다른 포장에 이미 붙어 있다 — 서버 글이 어느 포장인지까지 알려 준다
      if (res.status === 409) return { kind: 'error', text: j?.error ?? alreadyLinked(workOrderNumber, false).text };
      if (!res.ok) return { kind: 'error', text: j?.error ?? '발주 건에 연결하지 못했습니다.' };
      return j?.data?.check?.ok
        ? { kind: 'success', text: `${pkg.intakeNumber} · ${pkg.label} 에 연결 — ${j.data.summary}` }
        : { kind: 'warning', text: `${pkg.label} 에 연결했지만 ERP 엑셀과 다릅니다 — ${j?.data?.summary ?? ''}` };
    }
    const res = await fetcher(`/api/purchase-orders/${poId}/direct-link`, post({ work_order_id: workOrderId }));
    const j = await res.json().catch(() => ({}));
    if (res.status === 409) return alreadyLinked(workOrderNumber, j?.same_po === true);
    if (!res.ok) return { kind: 'error', text: j?.error ?? '발주서에 연결하지 못했습니다.' };
    // 딱 맞는 포장이 없으면 가장 가까운 포장에 붙고 ok:false 가 온다 — 다른 곳을 경고로 (2026-11-10 점검)
    if (j?.mode === 'package' && j?.ok === false) return { kind: 'warning', text: `발주서 ${j.label}에 연결했지만 ERP 엑셀과 다릅니다 — ${j.summary}` };
    return { kind: 'success', text: j?.mode === 'package' ? `발주서 ${j.label}에 연결했습니다 — ${j.summary}` : '선택한 발주서에 연결했습니다.' };
  } catch {
    return { kind: 'error', text: '발주서에 연결하지 못했습니다.' };
  }
}

/** 이미 붙어 있을 때 — 같은 발주서면 할 일이 없고, 다른 발주서면 바꾸는 길을 알린다 */
function alreadyLinked(number: string, samePo: boolean): PoLinkNotice {
  return samePo
    ? { kind: 'info', text: `작업의뢰서 ${number}는 이미 이 발주서에 연결되어 있습니다.` }
    : { kind: 'error', text: `작업의뢰서 ${number}는 이미 다른 발주서에 연결되어 있어 고른 발주서에는 연결하지 않았습니다. 바꾸려면 연결된 발주서 화면에서 연결을 끊은 뒤 다시 고르세요.` };
}
