import { useEffect, useRef, useState } from 'react';

import { Container } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { createFileRoute, useRouter, useRouterState } from '@tanstack/react-router';

import { requireMinimumRole } from '@/features/auth/auth-guard';
import { ShiftDepartmentEntry } from '@/features/shifts/components/ShiftDepartmentEntry';
import { ShiftManager } from '@/features/shifts/components/ShiftManager';
import { parseShiftManagerSearch } from '@/features/shifts/manager-search';
import { resolveShiftDayDate, SHIFT_DAY_VIEWPORT_QUERY } from '@/features/shifts/shift-day-view';

declare module '@tanstack/react-router' {
  interface HistoryState {
    shiftPersonEntryOwner?: string;
  }
}

/**
 * `/shifts/manage` — シフト管理画面。
 *
 * 認証は親レイアウト（`shifts/route.tsx`）で担保済み。ここでは MANAGER 以上の
 * ロールチェックのみを行う。スマホでは `date` を指定した日の画面を同じルートで開く。
 */
export const Route = createFileRoute('/shifts/manage')({
  validateSearch: parseShiftManagerSearch,
  beforeLoad: async (args) => {
    await requireMinimumRole(args, 'MANAGER');
  },
  component: ShiftManagePage,
});

function ShiftManagePage() {
  const search = Route.useSearch();
  const { department } = search;
  const navigate = Route.useNavigate();
  const router = useRouter();
  const isMobile = useMediaQuery(SHIFT_DAY_VIEWPORT_QUERY, false, {
    getInitialValueInEffect: false,
  });
  // 日の画面はスマホだけ。PC では URL に日付があっても月間カレンダーと割当パネルを使う
  // ルーターは検証前の未知のキーも search に残すため、日付は改めて検証してから使う
  const parsedSearch = parseShiftManagerSearch(search);
  const dayDate = isMobile ? resolveShiftDayDate(parsedSearch) : undefined;
  // 一覧から日の画面を開いたときだけ履歴を追加している。戻る操作で一覧へ戻れるかの判断に使う
  const openedFromListRef = useRef(false);
  // 人別分析の履歴を取り除いたあとに、置換で開く日。戻る操作は非同期のため URL の変化を待って反映する
  const pendingDayRef = useRef<string | null>(null);
  // 再読み込みや直接訪問では、この画面が積んだ履歴として扱わない。
  const [entryOwner] = useState(() => crypto.randomUUID());
  const historyOwner = useRouterState({
    select: (state) => state.location.state.shiftPersonEntryOwner,
  });
  const hasPersonMarker = parsedSearch.analysis === 'person';
  // 画面の search は遷移の完了後に変わるが、location は先に変わる。離れる途中かどうかの判断に使う
  const isLeavingPersonEntry = useRouterState({
    select: (state) => parseShiftManagerSearch(state.location.search).analysis !== 'person',
  });
  const ownsPersonEntry = hasPersonMarker && historyOwner === entryOwner;
  const isPersonEntry = dayDate !== undefined && ownsPersonEntry;
  useEffect(() => {
    // 「一覧」などで離れる途中に置換すると、移動先を上書きして日の画面へ引き戻してしまう
    if (isLeavingPersonEntry) return;
    if (!hasPersonMarker || ownsPersonEntry || !department || !parsedSearch.date) return;
    void navigate({ search: { department, date: parsedSearch.date }, replace: true });
  }, [
    isLeavingPersonEntry,
    hasPersonMarker,
    ownsPersonEntry,
    department,
    parsedSearch.date,
    navigate,
  ]);
  useEffect(() => {
    const pending = pendingDayRef.current;
    if (pending === null || isPersonEntry || !department) return;
    pendingDayRef.current = null;
    void navigate({ search: { department, date: pending }, replace: true });
  }, [isPersonEntry, department, navigate]);

  return (
    <Container
      size="xl"
      py={{ base: 0, sm: 'md' }}
      {...(dayDate ? { px: 0 } : department ? { px: { base: 0, sm: 'md' } } : {})}
    >
      {department ? (
        <ShiftManager
          key={department}
          departmentCode={department}
          isMobile={isMobile}
          dayDate={dayDate}
          onOpenDay={(date) => {
            openedFromListRef.current = true;
            void navigate({ search: { department, date } });
          }}
          onChangeDay={(date) => {
            if (isPersonEntry) {
              // 置換だと元の日が履歴に残るため、人別分析の履歴を戻して取り除いてから新しい日へ置換する
              pendingDayRef.current = date;
              router.history.back();
              return;
            }
            void navigate({ search: { department, date }, replace: true });
          }}
          personEntryActive={isPersonEntry}
          onPushPersonEntry={() => {
            if (dayDate)
              void navigate({
                search: { department, date: dayDate, analysis: 'person' },
                state: { shiftPersonEntryOwner: entryOwner },
              });
          }}
          onPopPersonEntry={() => {
            router.history.back();
          }}
          onExitDay={() => {
            if (openedFromListRef.current) {
              openedFromListRef.current = false;
              // 候補者から人別分析を開いていれば、その履歴の分も戻って一覧へ出る
              // 開いた直後は画面の search が追いついていないため、押した時点の location で判断する
              const { search: current, state } = router.state.location;
              const hasOwnEntry =
                parseShiftManagerSearch(current).analysis === 'person' &&
                state.shiftPersonEntryOwner === entryOwner;
              router.history.go(hasOwnEntry ? -2 : -1);
              return;
            }
            // URL を直接開いた場合は戻り先がないため、日付を除いた同じ部門の一覧を開く
            void navigate({ search: { department }, replace: true });
          }}
        />
      ) : (
        <ShiftDepartmentEntry
          onSelect={(selected) => {
            void navigate({ search: { department: selected } });
          }}
        />
      )}
    </Container>
  );
}
