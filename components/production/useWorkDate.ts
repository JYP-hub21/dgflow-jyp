'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/** 이 PC(한국 시간) 기준 오늘 — toISOString 은 UTC 라 새벽 0~9시에 전날로 잡혔다 */
export function localToday(now: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/**
 * 생산일자 · 납품일 칸.
 *
 * 예전에는 화면을 연 날로 고정돼, 화면을 켜 둔 채 다음 날 저장하면 어제 날짜로 들어갔다 (2026-11-16 점검 P14).
 * 사람이 날짜를 직접 고르지 않았으면 날이 바뀔 때 오늘로 따라가고, 따라갔다는 것을 화면에 알린다(rolledFrom).
 * 직접 고른 날짜는 건드리지 않는다.
 */
export function useWorkDate(initial?: string) {
  const [today, setToday] = useState(localToday);
  const [date, setDateState] = useState(initial || today);
  /** 날이 바뀌어 따라간 경우, 바뀌기 전 날짜 */
  const [rolledFrom, setRolledFrom] = useState<string | null>(null);
  const touched = useRef(false);
  const dateRef = useRef(date);
  const todayRef = useRef(today);

  useEffect(() => {
    const check = () => {
      const now = localToday();
      if (now === todayRef.current) return;
      const before = todayRef.current;
      todayRef.current = now;
      setToday(now);
      if (!touched.current && dateRef.current === before) {
        dateRef.current = now;
        setDateState(now);
        setRolledFrom(before);
      }
    };
    const timer = setInterval(check, 30_000);
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, []);

  const setDate = useCallback((value: string) => {
    touched.current = true;
    dateRef.current = value;
    setRolledFrom(null);
    setDateState(value);
  }, []);

  return { date, setDate, today, rolledFrom };
}
