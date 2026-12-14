import { describe, it, expect } from 'vitest';
import { fetchAll, fetchAllIn } from '@/lib/supabase/fetch-all';

/** 가짜 표 — range(from, to) 대로 잘라 준다 (Supabase 처럼 한 번에 최대 1,000줄) */
function table(n: number) {
  const rows = Array.from({ length: n }, (_, i) => i);
  let calls = 0;
  const page = async (from: number, to: number) => {
    calls++;
    return { data: rows.slice(from, Math.min(to, from + 999) + 1), error: null };
  };
  return { page, calls: () => calls };
}

describe('fetchAll — 동시에 읽어도 순서 · 개수 그대로 (2026-12-14)', () => {
  for (const n of [0, 1, 999, 1000, 1001, 3999, 4000, 4001, 34524]) {
    it(`${n}줄`, async () => {
      const t = table(n);
      const out = await fetchAll(t.page);
      expect(out.length).toBe(n);
      expect(out.every((v, i) => v === i)).toBe(true);
    });
  }

  it('오류는 그대로 던진다', async () => {
    await expect(fetchAll(async () => ({ data: null, error: { message: '읽기 실패' } }))).rejects.toThrow('읽기 실패');
  });
});

describe('fetchAllIn — 묶음을 동시에 읽고 묶음 순서대로 합친다', () => {
  it('2,555건을 150개씩', async () => {
    const ids = Array.from({ length: 2555 }, (_, i) => `w${i}`);
    const out = await fetchAllIn(ids, async (chunk, from, to) => {
      // 늦게 끝나는 묶음이 있어도 순서가 섞이면 안 된다
      await new Promise(r => setTimeout(r, Math.random() * 5));
      return { data: chunk.slice(from, to + 1), error: null };
    });
    expect(out).toEqual(ids);
  });
});
