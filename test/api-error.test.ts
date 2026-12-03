import { describe, expect, it } from 'vitest';

import { throwApiError } from '../src/lib/api-error';

const fallback = '操作に失敗しました';

/** throwApiError の拒否理由を取り出す */
async function rejectionOf(res: Response): Promise<unknown> {
  return throwApiError(res, fallback).then(
    () => undefined,
    (error: unknown) => error,
  );
}

async function expectError(res: Response, message: string) {
  const error = await rejectionOf(res);
  expect(error).toBeInstanceOf(Error);
  expect(error).toHaveProperty('message', message);
}

describe('throwApiError', () => {
  it('文字列の message をそのまま使う', async () => {
    await expectError(
      Response.json({ message: '権限がありません' }, { status: 403 }),
      '権限がありません',
    );
  });

  it('空文字列の message も維持する', async () => {
    await expectError(Response.json({ message: '' }, { status: 400 }), '');
  });

  it('message が欠落していればフォールバックを使う', async () => {
    await expectError(Response.json({}, { status: 500 }), fallback);
  });

  it('message が数値ならフォールバックを使う', async () => {
    await expectError(Response.json({ message: 1 }, { status: 500 }), fallback);
  });

  it('JSON の null・配列ならフォールバックを使う', async () => {
    await expectError(Response.json(null, { status: 500 }), fallback);
    await expectError(Response.json([], { status: 500 }), fallback);
  });

  it('空本文ならフォールバックを使う', async () => {
    await expectError(new Response(null, { status: 502 }), fallback);
  });

  it('HTML 本文ならフォールバックを使う', async () => {
    await expectError(new Response('<html>Bad Gateway</html>', { status: 502 }), fallback);
  });

  it('消費済みの Response でもフォールバックを使う', async () => {
    const res = Response.json({ message: 'x' });
    await res.text();
    await expectError(res, fallback);
  });
});
