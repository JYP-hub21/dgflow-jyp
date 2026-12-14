import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// 모듈 안에 확인 결과를 기억하므로 시험마다 새로 불러온다
async function load() {
  vi.resetModules();
  return import('@/lib/ai/key-status');
}

describe('aiKeyState — DG 프리즘 키 연결 확인', () => {
  const saved = process.env.ANTHROPIC_API_KEY;
  beforeEach(() => { vi.restoreAllMocks(); });
  afterEach(() => { process.env.ANTHROPIC_API_KEY = saved; vi.unstubAllGlobals(); });

  it('키가 없으면 missing — 밖으로 묻지 않는다', async () => {
    delete process.env.ANTHROPIC_API_KEY;
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const { aiKeyState } = await load();
    expect(await aiKeyState()).toBe('missing');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('401 이면 invalid, 200 이면 ok', async () => {
    process.env.ANTHROPIC_API_KEY = 'test-key-a';
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })));
    let m = await load();
    expect(await m.aiKeyState()).toBe('invalid');

    process.env.ANTHROPIC_API_KEY = 'test-key-b';
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    m = await load();
    expect(await m.aiKeyState()).toBe('ok');
  });

  it('네트워크 오류면 막지 않는다(ok)', async () => {
    process.env.ANTHROPIC_API_KEY = 'test-key-c';
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    const { aiKeyState } = await load();
    expect(await aiKeyState()).toBe('ok');
  });

  it('결과를 기억해 매번 묻지 않고, 키가 바뀌면 다시 묻는다', async () => {
    process.env.ANTHROPIC_API_KEY = 'test-key-d';
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { aiKeyState } = await load();
    await aiKeyState(); await aiKeyState(); await aiKeyState();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    process.env.ANTHROPIC_API_KEY = 'test-key-e';
    await aiKeyState();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('실제 호출에서 키 오류가 나면 바로 invalid 로 기억한다', async () => {
    process.env.ANTHROPIC_API_KEY = 'test-key-f';
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { aiKeyState, markAiKeyInvalid } = await load();
    expect(await aiKeyState()).toBe('ok');
    markAiKeyInvalid();
    expect(await aiKeyState()).toBe('invalid');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
