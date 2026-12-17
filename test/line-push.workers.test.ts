import { afterEach, describe, expect, it, vi } from 'vitest';

import { fetchLineRemainingQuota, sendLinePush } from '../src/server/line/push';

/** 本文の破棄（cancel）が失敗する応答を作る。 */
function responseFailingToCancel(status: number): Response {
  const body = new ReadableStream({
    cancel: () => Promise.reject(new Error('cancel failed')),
  });
  return new Response(body, { status });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('応答本文の破棄に失敗した場合', () => {
  it.each([
    [200, { ok: true }],
    [500, { ok: false, reason: 'http_500' }],
  ])('Push の結果は HTTP ステータス %i のとおりになる', async (status, expected) => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(responseFailingToCancel(status)),
    );

    await expect(
      sendLinePush('access-token', {
        to: 'line-user-id',
        messages: [{ type: 'text', text: 'テスト' }],
        retryKey: crypto.randomUUID(),
      }),
    ).resolves.toEqual(expected);
  });

  it('配信枠の確認に失敗した応答なら、残りの通数は null になる', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async () => responseFailingToCancel(500)),
    );

    await expect(fetchLineRemainingQuota('access-token')).resolves.toBeNull();
  });
});
