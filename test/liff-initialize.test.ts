import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { init, main } = vi.hoisted(() => ({ init: vi.fn(), main: vi.fn() }));

vi.mock('@line/liff/core', () => ({ liff: { init } }));
/** DOM を参照するモジュールを Workers 向けの型検査に含めないよう、パスは変数で渡す */
const BOOTSTRAP_PATH = '../src/bootstrap';

const PRIMARY = '?liff.state=%2Fshifts%3Fdate%3D2026-12-24';
const storage = new Map<string, string>();
const fetchMock = vi.fn<typeof fetch>();
const rootElement = { replaceChildren: vi.fn() };

/** 指定した検索文字列のページを開いた状態にする。 */
function openPage(search: string) {
  vi.stubGlobal('window', {
    location: { search, origin: 'https://app.example.com' },
    sessionStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
  });
}

/** アプリの起動処理を、ページの読み込みごとに新しく読み込む。 */
async function boot(search: string) {
  openPage(search);
  vi.resetModules();
  // 読み込みのたびに評価させ、アプリ本体を読み込んだ回数を数える
  vi.doMock('../src/main', () => {
    main();
    return {};
  });
  await import(/* @vite-ignore */ BOOTSTRAP_PATH);
}

beforeEach(() => {
  storage.clear();
  init.mockResolvedValue(undefined);
  fetchMock.mockImplementation(async () => Response.json({ liffId: '1234567890-AbcdEfgh' }));
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('document', {
    getElementById: () => rootElement,
    createElement: () => ({ setAttribute: vi.fn(), addEventListener: vi.fn(), textContent: '' }),
  });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('LIFF からの起動', () => {
  it('通常のアクセスでは LIFF を使わずにアプリを読み込む', async () => {
    await boot('?date=2026-12-24');

    await vi.waitFor(() => expect(main).toHaveBeenCalledTimes(1));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(init).not.toHaveBeenCalled();
  });

  it('一次転送では、初期化を終えるまでアプリ（ルーター・認証ガード）を読み込まない', async () => {
    let finish: () => void = () => undefined;
    init.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );

    await boot(PRIMARY);
    await vi.waitFor(() => expect(init).toHaveBeenCalledWith({ liffId: '1234567890-AbcdEfgh' }));

    expect(main).not.toHaveBeenCalled();
    finish();
    await vi.waitFor(() => expect(main).toHaveBeenCalledTimes(1));
    expect(storage.size).toBe(0);
  });

  it('二次転送後も印を手がかりに初期化し、印を消す', async () => {
    // 一次転送はページが遷移するため、初期化は完了しない
    init.mockImplementationOnce(() => new Promise<void>(() => undefined));
    await boot(PRIMARY);
    await vi.waitFor(() => expect(init).toHaveBeenCalledTimes(1));

    await boot('?date=2026-12-24');

    await vi.waitFor(() => expect(main).toHaveBeenCalledTimes(1));
    expect(init).toHaveBeenCalledTimes(2);
    expect(storage.size).toBe(0);
  });

  it.each<[string, () => void]>([
    ['SDK の初期化', () => init.mockRejectedValue(new Error('private-token'))],
    ['公開設定の取得', () => fetchMock.mockResolvedValue(new Response(null, { status: 404 }))],
  ])('%sに失敗したら案内を出し、アプリを読み込まず再試行できるようにする', async (_label, fail) => {
    fail();

    await boot(PRIMARY);

    await vi.waitFor(() => expect(rootElement.replaceChildren).toHaveBeenCalledTimes(1));
    expect(rootElement.replaceChildren.mock.calls[0]?.[0]).toMatchObject({
      textContent: 'LINEから画面を開けませんでした。再読み込みしてもう一度お試しください。',
    });
    expect(main).not.toHaveBeenCalled();
    expect(storage.size).toBe(1);
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain('private-token');
  });
});
