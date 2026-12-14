/**
 * DG 프리즘이 쓸 AI API 키가 지금 쓸 수 있는 상태인지 — 서버 전용.
 *
 * 2026-12-14: 개인 키가 12/9 에 만료돼 DG 프리즘이 오류만 냈다. 회사 계정으로 이관하면서 회사 키를 연결할 예정이라,
 * 그때까지는 오류 대신 "키를 연결하면 이용할 수 있다" 는 안내를 보이고 입력을 막는다.
 * 키를 넣으면(환경변수 ANTHROPIC_API_KEY) 코드 수정 없이 몇 분 안에 다시 열린다.
 *
 * 확인은 모델 목록 조회(GET /v1/models — 요금 없음)로 하고, 결과를 잠깐 기억해 매번 묻지 않는다.
 */
export type AiKeyState = 'ok' | 'missing' | 'invalid';

export { AI_KEY_NOTICE } from './notice';

const TTL_OK = 10 * 60_000;
const TTL_BAD = 2 * 60_000;
let cache: { key: string; state: AiKeyState; at: number } | null = null;

export async function aiKeyState(): Promise<AiKeyState> {
  const key = process.env.ANTHROPIC_API_KEY?.trim();
  if (!key) return 'missing';
  if (cache && cache.key === key && Date.now() - cache.at < (cache.state === 'ok' ? TTL_OK : TTL_BAD)) return cache.state;
  try {
    const res = await fetch('https://api.anthropic.com/v1/models?limit=1', {
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
    });
    const state: AiKeyState = res.status === 401 || res.status === 403 ? 'invalid' : 'ok';
    cache = { key, state, at: Date.now() };
    return state;
  } catch {
    // 확인 자체가 안 될 때(네트워크)는 막지 않는다 — 실제 호출에서 오류가 나면 그때 알린다
    return 'ok';
  }
}

/** 실제 호출에서 키 오류가 났을 때 — 다음 확인까지 '안 됨' 으로 기억 */
export function markAiKeyInvalid() {
  const key = process.env.ANTHROPIC_API_KEY?.trim();
  if (key) cache = { key, state: 'invalid', at: Date.now() };
}
