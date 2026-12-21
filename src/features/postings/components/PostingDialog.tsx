import { useState } from 'react';

import { Flex, Loader, Modal, Select, Stack, Text } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import {
  IconBrandLine,
  IconCheck,
  IconCopy,
  IconExternalLink,
  IconLink,
} from '@tabler/icons-react';

import { ErrorAlert, InfoAlert } from '@/components/AppAlert';
import { AppButton } from '@/components/AppButton';
import {
  DEPARTMENT_LABELS,
  departmentCodeSchema,
  type DepartmentCode,
} from '@/features/departments/schema';
import { formatDateTimeJst } from '@/features/invitations/lib';
import { useExternalBrowserOpener } from '@/features/liff/external-browser';

import { useIssuePostingLink } from '../queries';
import type { PostingLink } from '../schema';

const DEPARTMENT_OPTIONS = departmentCodeSchema.options.map((code) => ({
  value: code,
  label: DEPARTMENT_LABELS[code],
}));

type PostingDialogProps = {
  opened: boolean;
  /** 開いた時点で選ぶ部門。`null` は未選択 */
  initialDepartmentCode: DepartmentCode | null;
  onClose: () => void;
};

/**
 * 部門を選んでシフト表 PDF の公開リンクを発行し、共有するダイアログ。
 * @param opened - 表示するか
 * @param initialDepartmentCode - 開いた時点の部門絞り込み（全部門なら `null`）
 * @param onClose - ダイアログを閉じるときに呼ばれる
 */
export function PostingDialog({ opened, initialDepartmentCode, onClose }: PostingDialogProps) {
  // 共有操作3つを横に並べる幅を確保する。狭い画面は既定の幅のまま縦に並べる
  const isDesktop = useMediaQuery('(min-width: 48em)');

  return (
    <Modal opened={opened} onClose={onClose} title="印刷" size={isDesktop ? 'lg' : 'md'} centered>
      {/* 閉じると中身が破棄されるため、開き直すたびに初期状態から始まる */}
      <PostingForm initialDepartmentCode={initialDepartmentCode} />
    </Modal>
  );
}

function PostingForm({ initialDepartmentCode }: { initialDepartmentCode: DepartmentCode | null }) {
  const [departmentCode, setDepartmentCode] = useState(initialDepartmentCode);
  const issue = useIssuePostingLink();

  return (
    <Stack gap="md">
      <Text size="sm">公開済みのシフトからシフト表のPDFを作成します。</Text>

      {issue.data ? (
        <IssuedLink link={issue.data} onReset={() => issue.reset()} />
      ) : (
        <>
          <Select
            label="部門"
            placeholder="部門を選択"
            data={DEPARTMENT_OPTIONS}
            value={departmentCode}
            disabled={issue.isPending}
            onChange={(value) => {
              const parsed = departmentCodeSchema.safeParse(value);
              setDepartmentCode(parsed.success ? parsed.data : null);
              issue.reset();
            }}
            allowDeselect={false}
          />

          {issue.isError && <ErrorAlert>{issue.error.message}</ErrorAlert>}

          <AppButton
            intent="primary"
            leftSection={<IconLink size={16} />}
            disabled={!departmentCode}
            loading={issue.isPending}
            onClick={() => {
              if (departmentCode) issue.mutate(departmentCode);
            }}
          >
            リンクを発行
          </AppButton>
        </>
      )}
    </Stack>
  );
}

/** 発行したリンクの期限と、共有・コピー・閲覧の操作を表示する。 */
function IssuedLink({ link, onReset }: { link: PostingLink; onReset: () => void }) {
  const [copyResult, setCopyResult] = useState<'copied' | 'failed' | null>(null);
  const opener = useExternalBrowserOpener();
  const openExternal = opener.data;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link.url);
      setCopyResult('copied');
    } catch {
      setCopyResult('failed');
    }
  };

  return (
    <Stack gap="md">
      <Text size="sm">
        有効期限: {formatDateTimeJst(new Date(link.expiresAt))} まで（日本時間）
      </Text>

      <Flex direction={{ base: 'column', sm: 'row' }} wrap={{ sm: 'wrap' }} gap="sm">
        <AppButton
          intent="primary"
          component="a"
          href={`https://line.me/R/share?text=${encodeURIComponent(link.url)}`}
          target="_blank"
          rel="noopener noreferrer"
          leftSection={<IconBrandLine size={16} />}
        >
          LINEで送る
        </AppButton>
        <AppButton
          intent="secondary"
          leftSection={copyResult === 'copied' ? <IconCheck size={16} /> : <IconCopy size={16} />}
          onClick={() => void copy()}
        >
          リンクをコピー
        </AppButton>
        <AppButton
          intent="secondary"
          component="a"
          href={link.url}
          target="_blank"
          rel="noopener noreferrer"
          // a 要素では Mantine の loading 表示が崩れるため、スピナーをアイコンの位置に置いて高さを保つ
          disabled={opener.isLoading}
          aria-busy={opener.isLoading}
          leftSection={opener.isLoading ? <Loader size={16} /> : <IconExternalLink size={16} />}
          onClick={(event) => {
            // 準備中は外部ブラウザの手段が未確定のため、通常のリンクとしても起動させない
            if (opener.isLoading) {
              event.preventDefault();
              return;
            }
            // LIFF ブラウザ内では target="_blank" が外部ブラウザにならないため、SDK で開く
            if (!openExternal) return;
            event.preventDefault();
            openExternal(link.url);
          }}
        >
          自分で開く
        </AppButton>
      </Flex>

      {copyResult === 'copied' && <InfoAlert role="status">リンクをコピーしました</InfoAlert>}
      {copyResult === 'failed' && <ErrorAlert>リンクをコピーできませんでした</ErrorAlert>}

      <AppButton intent="tertiary" onClick={onReset}>
        部門を選び直す
      </AppButton>
    </Stack>
  );
}
