import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';

import app from '../src/index';

/** 認証なしで公開設定を取得する。 */
async function getConfig(liffUrl: string | undefined) {
  return app.request('/api/liff/config', {}, { ...env, LINE_LIFF_URL: liffUrl });
}

describe('GET /api/liff/config', () => {
  it.each([
    'https://liff.line.me/1234567890-AbcdEfgh',
    'https://liff.line.me/1234567890-AbcdEfgh/',
  ])('%s の LIFF ID だけを返す', async (liffUrl) => {
    const response = await getConfig(liffUrl);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ liffId: '1234567890-AbcdEfgh' });
  });

  it.each([undefined, '', 'https://example.com/1234567890-AbcdEfgh'])(
    'LIFF URL が %j なら 404 を返し、設定値を含めない',
    async (liffUrl) => {
      const response = await getConfig(liffUrl);

      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ message: 'LIFF is not configured' });
    },
  );
});
