import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { MantineProvider } from '@mantine/core';
import { describe, expect, it } from 'vitest';

import { AssignedAvailabilityIcon } from '../src/features/shifts/components/AssignedAvailabilityIcon';
import {
  CompactCandidateRow,
  InstructorCard,
} from '../src/features/shifts/components/CandidateRows';

const props = {
  readOnly: false,
  instructor: {
    id: 'a',
    displayName: '青木',
    displayNameKana: null,
    status: 'ACTIVE',
    certifications: [],
    isAssigned: false,
    hasConflict: false,
    hasQualificationWarning: false,
    seasonWorkDaysOutsideMonth: 0,
  },
  departmentCode: 'ski' as const,
  checked: false,
  onToggle: () => {},
  conflictLabel: undefined,
  load: 0,
  fairShareAverage: 0,
  maxAbsDeviation: 0,
  availability: {
    instructorId: 'a',
    date: '2026-01-15',
    type: 'UNAVAILABLE' as const,
    note: null,
  },
};

const render = (element: ReactElement) =>
  renderToStaticMarkup(createElement(MantineProvider, null, element));

/** 候補行の本体（role="checkbox"）の開始タグを取り出す。 */
function checkboxTag(html: string) {
  const tag = html.match(/<button[^>]*role="checkbox"[^>]*>/)?.[0];
  if (!tag) throw new Error('候補行がありません');
  return tag;
}

describe.each([
  [
    'PC の候補カード',
    (override: Partial<typeof props> | { conflictLabel: string }) =>
      createElement(InstructorCard, { ...props, ...override }),
  ],
  [
    'モバイルの候補行',
    (override: Partial<typeof props> | { conflictLabel: string }) =>
      createElement(CompactCandidateRow, { ...props, ...override, onAnalyze: () => {} }),
  ],
])('%s（勤務不可の申告あり）', (_name, row) => {
  it('未選択でも選択できる', () => {
    expect(checkboxTag(render(row({})))).not.toContain('disabled');
  });

  it.each([
    ['同日の競合', { conflictLabel: 'スキー / 午後' }],
    ['読み取り専用', { readOnly: true }],
  ])('%sでは選択できない', (_case, override) => {
    expect(checkboxTag(render(row(override)))).toContain('disabled');
  });
});

describe('配置名の勤務可否アイコン', () => {
  it('勤務不可はラベル付きの赤い × で示す', () => {
    const html = render(
      createElement(AssignedAvailabilityIcon, {
        availability: props.availability,
        ready: true,
        failed: false,
      }),
    );
    expect(html).toContain('勤務不可');
    expect(html).toContain('--mantine-color-red-6');
  });
});
