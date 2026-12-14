/**
 * 끝까지 나눠 읽기 — Supabase(PostgREST)는 한 번에 최대 1,000줄만 돌려준다(`.limit(5000)` 을 줘도 1,000).
 * 넘으면 오류 없이 잘려 합계 · 마지막 생산일 · 진행률이 조용히 틀린다 (2026-11-10 전체 점검).
 * 같은 순서가 보장되도록 호출하는 쪽에서 `.order(...)` 를 꼭 건다.
 *
 *   const rows = await fetchAll((from, to) => supabase.from('t').select('a').order('id').range(from, to));
 *
 * 2026-12-14: 1년 치 작업의뢰서(2,378건 · 품목 3만 4천 줄)를 가져온 뒤 화면이 20초 넘게 걸렸다.
 * 1,000줄씩 '차례로' 수십 번 읽었기 때문 → 쪽(page)과 묶음(chunk)을 '동시에' 읽는다. 순서 · 결과는 그대로.
 */
const PAGE = 1000;
/** 한 번에 같이 읽는 쪽 수 */
const PAGES_AT_ONCE = 4;
/** fetchAllIn 이 한 번에 같이 읽는 묶음 수 (묶음 안의 쪽은 2개씩 → 동시에 최대 12요청) */
const CHUNKS_AT_ONCE = 6;

type PageResult<T> = { data: T[] | null; error: { message: string } | null };

export async function fetchAll<T>(
  page: (from: number, to: number) => PromiseLike<PageResult<T>>,
  pagesAtOnce = PAGES_AT_ONCE,
): Promise<T[]> {
  const out: T[] = [];
  for (let offset = 0; ; offset += PAGE * pagesAtOnce) {
    const batch = await Promise.all(Array.from({ length: pagesAtOnce }, (_, i) => {
      const from = offset + i * PAGE;
      return page(from, from + PAGE - 1);
    }));
    for (const { data, error } of batch) {
      if (error) throw new Error(error.message);
      out.push(...(data ?? []));
      // 1,000줄이 안 차면 거기가 끝 — 같은 묶음의 뒤쪽 쪽은 비어 있다
      if (!data || data.length < PAGE) return out;
    }
  }
}

/** `.in('열', ids)` 가 너무 길면 주소 길이 한도에 걸린다 — 묶음으로 나눠 동시에 읽고, 묶음 순서대로 합친다 */
export async function fetchAllIn<T>(
  ids: string[],
  page: (chunk: string[], from: number, to: number) => PromiseLike<PageResult<T>>,
  chunkSize = 150,
): Promise<T[]> {
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += chunkSize) chunks.push(ids.slice(i, i + chunkSize));
  const out: T[] = [];
  for (let i = 0; i < chunks.length; i += CHUNKS_AT_ONCE) {
    const results = await Promise.all(chunks.slice(i, i + CHUNKS_AT_ONCE)
      .map(chunk => fetchAll<T>((from, to) => page(chunk, from, to), 2)));
    for (const rows of results) out.push(...rows);
  }
  return out;
}
