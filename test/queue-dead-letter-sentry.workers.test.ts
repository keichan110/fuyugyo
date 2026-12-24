import {
  createExecutionContext,
  createMessageBatch,
  env,
  getQueueResult,
  waitOnExecutionContext,
} from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';

import app from '../src/index';
import { DEAD_LETTER_QUEUE, QUEUE_MESSAGE_TYPES } from '../src/server/dead-letter';

const SENTRY_ENV = { ...env, SENTRY_DSN: 'https://public@sentry.example.com/1' };

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('失敗専用キューの Sentry 送信', () => {
  it('同じ種別のバッチが続いても、SDK は起動ごとのイベントを送る', async () => {
    // SDK は差し替えず、外部への送信だけを受け止める
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    for (const userId of ['secret-a', 'secret-b']) {
      const batch = createMessageBatch(DEAD_LETTER_QUEUE, [
        {
          id: userId,
          timestamp: new Date(),
          attempts: 1,
          body: { type: QUEUE_MESSAGE_TYPES.weeklyScheduleSend, userId },
        },
      ]);
      const ctx = createExecutionContext();
      await app.queue(batch, SENTRY_ENV, ctx);
      await waitOnExecutionContext(ctx);
      expect((await getQueueResult(batch, ctx)).ackAll).toBe(true);
    }

    const sent = await Promise.all(
      fetchMock.mock.calls.map(([input, init]) => new Request(input, init).text()),
    );
    const events = sent.filter((body) =>
      body.includes('Operation failed: queue.dead-letter (weekly-line-schedule.send)'),
    );
    expect(events).toHaveLength(2);
    expect(sent.join('\n')).not.toContain('secret');
  });
});
