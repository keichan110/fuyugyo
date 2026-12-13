import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createClient } from '@libsql/client';
import { chromium } from '@playwright/test';
import { drizzle } from 'drizzle-orm/libsql';

import { scheduleToday } from '../../src/lib/schedule-date-range.ts';
import { AUTH_COOKIE } from '../../src/server/auth/cookies.ts';
import { signJwt } from '../../src/server/auth/jwt.ts';
import { toJwtPayload } from '../../src/server/auth/user.ts';
import {
  certificationRequirements,
  certifications,
  departmentShiftTypes,
  instructorCertifications,
  instructors,
  notifications,
  shiftAssignments,
  shifts,
  shiftTypes,
  users,
} from '../../src/server/db/schema.ts';
import { getLocalD1Path } from '../lib/get-local-d1-path.ts';
import { captureAvailability } from './member-availability.ts';
import { captureChapter } from './scenes.ts';

const chapters = [
  'member/getting-started',
  'member/schedule',
  'member/availability',
  'member/shifts',
  'member/notifications',
  'manager/users',
  'manager/roster',
  'manager/shift-management',
  'manager/season-analysis',
];
const chapter = process.argv[2];
if (!chapter || !chapters.includes(chapter) || process.argv.length !== 3) {
  throw new Error(
    `使い方: pnpm exec tsx scripts/manual/capture.ts <章ID>（${chapters.join('、')}）`,
  );
}
const [role, slug] = chapter.split('/');
const manager = {
  id: '00000000-0000-4000-8000-00000000a002',
  displayName: '佐藤 花子',
  role: 'MANAGER' satisfies typeof users.$inferInsert.role,
  isActive: true,
};

const port = Number(process.env.MANUAL_PORT ?? 5190);
if (!Number.isInteger(port) || port < 1024 || port > 65535) {
  throw new Error('MANUAL_PORT は 1024〜65535 の整数を指定してください');
}

const origin = `http://127.0.0.1:${port}`;
const scratch = await mkdtemp(join(tmpdir(), 'fuyugyo-manual-'));
const persistDir = join(scratch, 'd1');
const stagedImages = join(scratch, 'images');
const cloudflareEnv = `manual-${randomUUID()}`;
const varsFile = `.dev.vars.${cloudflareEnv}`;
const secret = randomBytes(32).toString('hex');
const member = {
  id: '00000000-0000-4000-8000-00000000a003',
  displayName: '鈴木 次郎',
  role: 'MEMBER' satisfies typeof users.$inferInsert.role,
  isActive: true,
};
const instructor = {
  id: '00000000-0000-4000-8000-00000000b003',
  lastName: '鈴木',
  firstName: '次郎',
};

const today = scheduleToday();

try {
  await writeFile(
    varsFile,
    `JWT_SECRET=${secret}\nLINE_CHANNEL_SECRET=manual-dummy\nAPP_URL=${origin}\nSENTRY_DSN=\n`,
    { flag: 'wx', mode: 0o600 },
  );
  // 既存の起動設定に撮影専用のポートと永続化先を渡す。
  process.env.CLOUDFLARE_ENV = cloudflareEnv;
  process.env.E2E_PORT = String(port);
  process.env.E2E_PERSIST_DIR = persistDir;
  process.env.SENTRY_AUTH_TOKEN = '';
  process.env.VITE_SENTRY_DSN = '';
  process.env.WRANGLER_SEND_METRICS = 'false';

  execFileSync(
    'pnpm',
    [
      'exec',
      'wrangler',
      'd1',
      'migrations',
      'apply',
      'fuyugyo',
      '--local',
      '--persist-to',
      persistDir,
    ],
    { stdio: 'inherit', env: { ...process.env, CLOUDFLARE_ENV: '' } },
  );
  const client = createClient({ url: `file:${getLocalD1Path(persistDir)}` });
  try {
    const db = drizzle(client);
    await db.batch([
      db.insert(instructors).values({ ...instructor, status: 'ACTIVE' }),
      db.insert(users).values({
        ...member,
        lineUserId: 'manual-member',
        instructorId: chapter === 'manager/users' ? null : instructor.id,
      }),
    ]);
    if (role === 'manager') {
      await db.insert(users).values({ ...manager, lineUserId: 'manual-manager' });
    }
    if (
      [
        'member/schedule',
        'member/shifts',
        'manager/shift-management',
        'manager/season-analysis',
      ].includes(chapter)
    ) {
      const shiftTypeId = randomUUID();
      const shiftId = randomUUID();
      const departmentShiftTypeId = randomUUID();
      const certificationId = randomUUID();
      await db.batch([
        db.insert(shiftTypes).values({ id: shiftTypeId, name: '一般レッスン' }),
        db
          .insert(departmentShiftTypes)
          .values({ id: departmentShiftTypeId, departmentCode: 'ski', shiftTypeId, sortOrder: 1 }),
        db.insert(shifts).values({
          id: shiftId,
          date: new Date(`${today}T00:00:00Z`),
          departmentCode: 'ski',
          shiftTypeId,
          requiredCount: 2,
          status: chapter === 'manager/shift-management' ? 'DRAFT' : 'PUBLISHED',
          description: '集合場所はスクール受付です。',
        }),
        db.insert(certifications).values({
          id: certificationId,
          departmentCode: 'ski',
          name: '公認スキー指導員',
          shortName: '指導員',
          organization: 'SAJ',
        }),
        db
          .insert(certificationRequirements)
          .values({ departmentShiftTypeId, certificationId, tierRank: 1 }),
        db
          .insert(instructorCertifications)
          .values({ instructorId: instructor.id, certificationId }),
        db.insert(shiftAssignments).values({ shiftId, instructorId: instructor.id }),
      ]);
    }
    if (chapter === 'member/notifications') {
      const published = Date.now();
      await db.insert(notifications).values([
        {
          userId: member.id,
          title: 'シフトが公開されました',
          body: '一般レッスンの勤務予定を確認してください。',
          actionUrl: `/shifts?date=${today}`,
          eventKey: 'manual-shift-published',
          createdAt: new Date(published),
        },
        {
          // 履歴で既読の見え方を示すための、古い既読のお知らせ
          userId: member.id,
          title: '希望シフトの提出期限が近づいています',
          body: '提出期限までに、勤務の可否を入力してください。',
          actionUrl: null,
          eventKey: 'manual-availability-reminder',
          createdAt: new Date(published - 24 * 60 * 60 * 1000),
          readAt: new Date(published - 23 * 60 * 60 * 1000),
        },
      ]);
    }
  } finally {
    client.close();
  }

  // Vite の設定が撮影用の環境変数を読むよう、設定後に読み込む。
  const { createServer } = await import('vite');
  const server = await createServer({
    cacheDir: join(scratch, 'vite-cache'),
    server: { host: '127.0.0.1', strictPort: true },
  });
  try {
    await server.listen();
    const browser = await chromium.launch();
    try {
      const token = await signJwt(
        toJwtPayload(role === 'manager' ? manager : member),
        secret,
        '2h',
      );
      const month = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
      month.setUTCMonth(month.getUTCMonth() + 1);
      await mkdir(stagedImages);
      const options = {
        origin,
        today,
        cookie: { name: AUTH_COOKIE, value: token, url: origin, httpOnly: true },
        month: month.toISOString().slice(0, 7),
        images: stagedImages,
      };
      if (chapter === 'member/availability') {
        await captureAvailability(browser, options);
      } else {
        await captureChapter(chapter, browser, options);
      }
    } finally {
      await browser.close();
    }
  } finally {
    await server.close();
  }

  // 全画面の撮影が成功してから掲載用の画像を更新する。
  await cp(stagedImages, `docs/manual/${role}/images/${slug}`, { recursive: true });
  console.log(`${chapter} の画像を更新しました`);
} finally {
  await Promise.all([rm(varsFile, { force: true }), rm(scratch, { recursive: true, force: true })]);
}
