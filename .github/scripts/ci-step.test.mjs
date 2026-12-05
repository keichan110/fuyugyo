import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';

import { buildStepRecord, parseArgs, runCommand, runStep, STEP_SCHEMA } from './ci-step.mjs';

const node = process.execPath;

test('引数: --id と -- 以降のコマンドを読み、不正な指定は拒否する', () => {
  assert.deepEqual(parseArgs(['--id', 'lint', '--parser', 'eslint', '--', 'pnpm', 'run', 'lint']), {
    id: 'lint',
    name: 'lint',
    parser: 'eslint',
    commandLine: ['pnpm', 'run', 'lint'],
  });
  assert.throws(() => parseArgs(['--id', 'lint']), /コマンド/);
  assert.throws(() => parseArgs(['--id', 'Bad Id', '--', 'x']), /識別子/);
  assert.throws(() => parseArgs(['--parser', 'tsc', '--', 'x']), /識別子/);
});

test('実行: 出力を素通しにしつつ時系列に連結して取り込み、終了コードをそのまま返す', async () => {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const seen = [];
  stdout.on('data', (chunk) => seen.push(`out:${chunk}`));
  stderr.on('data', (chunk) => seen.push(`err:${chunk}`));
  const result = await runCommand({
    command: node,
    args: ['-e', "console.log('hello'); console.error('oops'); process.exit(3)"],
    stdout,
    stderr,
  });
  assert.equal(result.exitCode, 3);
  assert.equal(result.cancelled, false);
  assert.match(result.output, /hello/);
  assert.match(result.output, /oops/);
  assert.ok(seen.some((line) => line.startsWith('out:hello')));
  assert.ok(seen.some((line) => line.startsWith('err:oops')));
});

test('実行: 起動できないコマンドは終了コード 127 の失敗として扱う', async () => {
  const result = await runCommand({
    command: 'definitely-not-a-command-xyz',
    args: [],
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  assert.equal(result.exitCode, 127);
  assert.match(result.output, /definitely-not-a-command-xyz/);
});

test('記録: 失敗・成功・キャンセルの状態と、コミット・試行・解析結果を残す', () => {
  const env = {
    GITHUB_JOB: 'static',
    CI_HEAD_SHA: 'a'.repeat(40),
    GITHUB_SHA: 'b'.repeat(40),
    GITHUB_RUN_ID: '42',
    GITHUB_RUN_ATTEMPT: '2',
  };
  const base = {
    id: 'lint',
    name: 'lint',
    parser: 'tsc',
    commandLine: ['pnpm', 'run', 'lint'],
    env,
  };
  const failure = buildStepRecord({
    ...base,
    result: {
      exitCode: 1,
      cancelled: false,
      durationMs: 5,
      output: 'src/a.ts(1,2): error TS1: bad\n',
    },
  });
  assert.equal(failure.schema, STEP_SCHEMA);
  assert.equal(failure.status, 'failure');
  assert.equal(failure.sha, 'a'.repeat(40));
  assert.equal(failure.runAttempt, 2);
  assert.equal(failure.command, 'pnpm run lint');
  assert.equal(failure.diagnostics.length, 1);
  assert.match(failure.outputTail, /TS1: bad/);

  const success = buildStepRecord({
    ...base,
    result: { exitCode: 0, cancelled: false, durationMs: 1, output: '' },
  });
  assert.equal(success.status, 'success');
  const cancelled = buildStepRecord({
    ...base,
    result: { exitCode: 143, cancelled: true, durationMs: 1, output: '' },
  });
  assert.equal(cancelled.status, 'cancelled');
});

test('ラッパー: コマンドの終了コードを変えず、記録ファイルを書く', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ci-step-'));
  try {
    const env = {
      ...process.env,
      CI_REPORT_DIR: dir,
      GITHUB_JOB: 'demo',
      CI_HEAD_SHA: 'c'.repeat(40),
    };
    const code = await runStep(
      ['--id', 'boom', '--parser', 'none', '--', node, '-e', 'process.exit(7)'],
      env,
    );
    assert.equal(code, 7);
    const record = JSON.parse(readFileSync(join(dir, 'demo--boom.json'), 'utf8'));
    assert.equal(record.status, 'failure');
    assert.equal(record.exitCode, 7);
    assert.equal(record.sha, 'c'.repeat(40));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ラッパー: 記録を書けなくてもコマンドの合否は変えない', async () => {
  // 出力先がファイルのためディレクトリを作れず、記録の保存は失敗する
  const env = { ...process.env, CI_REPORT_DIR: process.execPath, GITHUB_JOB: 'demo' };
  const error = console.error;
  console.error = () => {};
  try {
    assert.equal(await runStep(['--id', 'ok', '--', node, '-e', 'process.exit(0)'], env), 0);
    assert.equal(await runStep(['--id', 'ng', '--', node, '-e', 'process.exit(5)'], env), 5);
  } finally {
    console.error = error;
  }
});
