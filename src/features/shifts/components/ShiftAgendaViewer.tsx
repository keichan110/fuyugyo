import { Fragment, memo, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';

import {
  Affix,
  Box,
  Group,
  Select,
  Stack,
  Switch,
  Text,
  Title,
  Transition,
  UnstyledButton,
} from '@mantine/core';
import { useWindowScroll } from '@mantine/hooks';
import { AgendaView } from '@mantine/schedule';
import type { ScheduleEventData } from '@mantine/schedule';
import { IconPrinter } from '@tabler/icons-react';

import { ErrorAlert, InfoAlert } from '@/components/AppAlert';
import { AppButton } from '@/components/AppButton';
import { useMe } from '@/features/auth/queries';
import { getDepartmentAppearance } from '@/features/departments/appearance';
import { departmentCodeSchema, type DepartmentCode } from '@/features/departments/schema';
import { useWeatherByDate, WeatherAttribution, WeatherDayRow } from '@/features/weather';
import type { DaySummary } from '@/features/weather/daily';
import { lastDateOfMonth } from '@/lib/date';

import { containsInstructorAssignment, filterAgendaDaysByInstructor } from '../aggregators';
import { pickPrintTargetDate } from '../print-target';
import { fetchShiftAgendaPage, useShiftAgendaFuture } from '../queries';
import type { ShiftAgendaDay, ShiftAgendaResponse, ShiftViewItem } from '../schema';
import { addDays, getCalendarDayColor, shortDateLabel, toMonth } from '../view-utils';
import classes from './ShiftAgendaViewer.module.css';
import { ShiftAttendeeRow } from './ShiftAttendeeRow';
import { ShiftPrintDialog } from './ShiftPrintDialog';

type ShiftAgendaViewerProps = {
  /** 初回表示の起点日（YYYY-MM-DD） */
  date: string;
  /** 画面上で主に見えている日付の変更通知 */
  onVisibleDateChange: (date: string) => void;
};

/** 稼働日だけを縦に積むシフト表アジェンダ */
export function ShiftAgendaViewer({ date, onVisibleDateChange }: ShiftAgendaViewerProps) {
  const initialDateRef = useRef(date);
  const lastVisibleDateRef = useRef(date);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const [pastPages, setPastPages] = useState<ShiftAgendaResponse[]>([]);
  const [isLoadingPast, setIsLoadingPast] = useState(false);
  const [hasReachedPastEnd, setHasReachedPastEnd] = useState(false);
  const [pastError, setPastError] = useState<string | null>(null);
  const [departmentCode, setDepartmentCode] = useState<DepartmentCode | null>(null);
  const [showMineOnly, setShowMineOnly] = useState(false);
  const [printMonth, setPrintMonth] = useState<string | null>(null);
  const me = useMe();
  const myInstructorId = me.data?.instructorId ?? null;
  const effectiveShowMineOnly = showMineOnly && myInstructorId !== null;
  const future = useShiftAgendaFuture(initialDateRef.current, departmentCode ?? undefined);

  const futureDays = useMemo(
    () => future.data?.pages.flatMap((page) => page.days) ?? [],
    [future.data],
  );
  const pastDays = useMemo(() => pastPages.flatMap((page) => page.days), [pastPages]);
  const days = useMemo(() => mergeAgendaDays([...pastDays, ...futureDays]), [futureDays, pastDays]);
  const filteredDays = useMemo(
    () => (effectiveShowMineOnly ? filterAgendaDaysByInstructor(days, myInstructorId) : days),
    [days, effectiveShowMineOnly, myInstructorId],
  );
  const firstDate = days[0]?.date ?? initialDateRef.current;

  const { hasNextPage, isFetchingNextPage, fetchNextPage } = future;

  // 未来側の続読用。取得状態の変化で監視を張り直すことで、番兵が画面内に留まっていても次ページへ進める。
  // departmentCode は部門切り替え時に監視を更新するためだけの依存。
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel) {
      return;
    }

    const observer = new IntersectionObserver((entries) => {
      const entry = entries[0];
      if (entry?.isIntersecting && hasNextPage && !isFetchingNextPage) {
        void fetchNextPage();
      }
    });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [departmentCode, hasNextPage, isFetchingNextPage, fetchNextPage]);

  // 親の再描画で変わりうるコールバックは Observer に持ち込まず、常に最新のものを呼ぶ
  const notifyVisibleDate = useEffectEvent((nextDate: string) => {
    onVisibleDateChange(nextDate);
  });

  useEffect(() => {
    const elements = Array.from(document.querySelectorAll<HTMLElement>('[data-agenda-date]'));
    if (elements.length === 0) {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
        const nextDate = visible?.target.getAttribute('data-agenda-date');
        if (nextDate && nextDate !== lastVisibleDateRef.current) {
          lastVisibleDateRef.current = nextDate;
          notifyVisibleDate(nextDate);
        }
      },
      { threshold: [0.35, 0.7] },
    );

    for (const element of elements) {
      observer.observe(element);
    }
    return () => observer.disconnect();
  }, [filteredDays]);

  const loadPast = async () => {
    setIsLoadingPast(true);
    setPastError(null);
    try {
      const page = await fetchShiftAgendaPage({
        cursor: firstDate,
        direction: 'past',
        limit: 7,
        ...(departmentCode ? { departmentCode } : {}),
      });
      if (page.days.length === 0 || page.pageInfo.previousCursor === null) {
        setHasReachedPastEnd(true);
        return;
      }
      setPastPages((current) => [page, ...current]);
    } catch (err) {
      setPastError(err instanceof Error ? err.message : '過去のアジェンダ取得に失敗しました');
    } finally {
      setIsLoadingPast(false);
    }
  };

  const changeDepartment = (nextDepartmentCode: DepartmentCode | null) => {
    if (nextDepartmentCode === departmentCode) return;
    setDepartmentCode(nextDepartmentCode);
    setPastPages([]);
    setPastError(null);
    setHasReachedPastEnd(false);
  };

  return (
    <>
      <Stack gap="md">
        <Title order={2}>シフト表</Title>

        <Group align="flex-end" justify="space-between" gap="sm">
          <Group align="flex-end" gap="sm">
            <Select
              label="部門"
              data={[
                { value: 'all', label: 'すべて' },
                ...departmentCodeSchema.options.map((code) => ({
                  value: code,
                  label: getDepartmentAppearance(code).label,
                })),
              ]}
              value={departmentCode ?? 'all'}
              onChange={(value) => {
                const parsed = departmentCodeSchema.safeParse(value);
                changeDepartment(parsed.success ? parsed.data : null);
              }}
              allowDeselect={false}
              size="sm"
              w={{ base: '100%', sm: 220 }}
            />
            <Switch
              label="自分だけ"
              checked={effectiveShowMineOnly}
              disabled={!myInstructorId}
              onChange={(event) => setShowMineOnly(event.currentTarget.checked)}
            />
          </Group>
          <AppButton
            intent="tertiary"
            type="button"
            size="sm"
            leftSection={<IconPrinter size={16} />}
            onClick={() => setPrintMonth(measurePrintTargetMonth(date))}
          >
            印刷
          </AppButton>
        </Group>

        <AppButton
          intent="tertiary"
          type="button"
          size="sm"
          onClick={() => void loadPast()}
          loading={isLoadingPast}
          disabled={hasReachedPastEnd}
        >
          以前を表示
        </AppButton>

        {pastError && <ErrorAlert>{pastError}</ErrorAlert>}
        {hasReachedPastEnd && <InfoAlert>これ以上遡れるシフトはありません。</InfoAlert>}
        {future.isLoading && (
          <Text c="dimmed" size="sm">
            読み込み中...
          </Text>
        )}
        {future.isError && (
          <ErrorAlert>{future.error?.message ?? 'アジェンダの取得に失敗しました'}</ErrorAlert>
        )}

        {filteredDays.length === 0 && !future.isLoading && (
          <Text c="dimmed" size="sm">
            {effectiveShowMineOnly ? '自分の勤務はありません。' : '表示できるシフトはありません。'}
          </Text>
        )}

        <AgendaDayList days={filteredDays} myInstructorId={myInstructorId} />
        <WeatherAttribution />

        <Box ref={sentinelRef} mih={1} />
        {future.isFetchingNextPage && (
          <Text c="dimmed" size="sm" ta="center">
            続きを読み込み中...
          </Text>
        )}
      </Stack>

      <ShiftPrintDialog month={printMonth} onClose={() => setPrintMonth(null)} />

      <BackToTopButton />
    </>
  );
}

/**
 * 「↑ 上へ戻る」の固定ボタン。
 * スクロール位置はここだけが購読し、一覧や親の再描画を起こさないようにする。
 */
function BackToTopButton() {
  const [scroll, scrollTo] = useWindowScroll();

  return (
    <Affix
      className={classes.backToTop}
      position={{
        bottom:
          'calc(20px + max(var(--mobile-navigation-visible-offset, var(--app-shell-footer-offset, 0px)), env(safe-area-inset-bottom, 0px)))',
        right: 20,
      }}
    >
      <Transition transition="fade" mounted={scroll.y > 240}>
        {(transitionStyles) => (
          <AppButton
            intent="secondary"
            size="xs"
            radius="xl"
            style={transitionStyles}
            onClick={() => scrollTo({ y: 0 })}
          >
            ↑ 上へ戻る
          </AppButton>
        )}
      </Transition>
    </Affix>
  );
}

/**
 * 印刷ダイアログの初期月を、いま画面に見えている日付から決める。
 * スクロール中に更新される URL の日付は表示割合で選ばれるため、押した時点の表示位置を計測し直す。
 * @param fallbackDate - 画面に日付が見えないときに使う日付（URL の日付）
 */
function measurePrintTargetMonth(fallbackDate: string): string {
  const rects = Array.from(document.querySelectorAll<HTMLElement>('[data-agenda-date]')).flatMap(
    (element) => {
      const date = element.dataset['agendaDate'];
      if (!date) {
        return [];
      }
      const rect = element.getBoundingClientRect();
      return [{ date, top: rect.top, bottom: rect.bottom }];
    },
  );
  // 固定ヘッダーの下だけが実際に読める領域のため、その下端を表示領域の上端として扱う
  const headerBottom = document.querySelector('header')?.getBoundingClientRect().bottom ?? 0;

  return toMonth(
    pickPrintTargetDate({
      rects,
      viewportTop: headerBottom,
      viewportBottom: window.innerHeight,
      fallbackDate,
    }),
  );
}

/** シフトイベントに付随するペイロード（イベント ID から引いて renderEvent 内で参照する） */
type ShiftEventPayload =
  | { kind: 'shift'; shift: ShiftViewItem; includesMe: boolean }
  | { kind: 'weather'; day: DaySummary };

/** 稼働日を月ごとにグルーピングする（月が変わったことを識別しやすくするため、月ごとに 1つの AgendaView を描画する） */
function groupDaysByMonth(days: ShiftAgendaDay[]): Map<string, ShiftAgendaDay[]> {
  const byMonth = new Map<string, ShiftAgendaDay[]>();
  for (const day of days) {
    const month = toMonth(day.date);
    const list = byMonth.get(month);
    if (list) {
      list.push(day);
    } else {
      byMonth.set(month, [day]);
    }
  }
  return byMonth;
}

/** 1か月分の AgendaView に渡すイベントと、イベント ID から引ける payload */
type MonthEvents = {
  month: string;
  events: ScheduleEventData[];
  payloads: Map<ScheduleEventData['id'], ShiftEventPayload>;
};

/**
 * 稼働日配列を AgendaView 用の終日イベント配列へ変換する。
 * シフトは時刻を持たないため、当日 0時〜翌日 0時の終日イベントとして表現する。
 * payload は AgendaView 経由では参照同一性に頼れないため、イベント ID をキーにした Map で別に返す。
 */
function buildMonthEvents(
  month: string,
  days: ShiftAgendaDay[],
  myInstructorId: string | null,
  weatherByDate: ReadonlyMap<string, DaySummary>,
): MonthEvents {
  const events: ScheduleEventData[] = [];
  const payloads = new Map<ScheduleEventData['id'], ShiftEventPayload>();
  for (const day of days) {
    const weather = weatherByDate.get(day.date);
    // 天気行は同日の先頭に出す。AgendaView は開始時刻→長さの順に安定ソートするため、
    // シフトと同じ開始・終了で先に push しておけば先頭に残る。
    // シフトのない日に追加すると天気だけの日付が生まれるため、稼働日のみ対象にする。
    if (weather && day.shifts.length > 0) {
      const id = `weather-${day.date}`;
      events.push({
        id,
        title: '天気',
        color: 'gray',
        start: `${day.date} 00:00:00`,
        end: `${addDays(day.date, 1)} 00:00:00`,
      });
      payloads.set(id, { kind: 'weather', day: weather });
    }
    for (const shift of day.shifts) {
      events.push({
        id: shift.id,
        title: shift.shiftType.name,
        start: `${shift.date} 00:00:00`,
        end: `${addDays(shift.date, 1)} 00:00:00`,
        // AgendaView の左端バーで部門を判別できるよう、部門固有の色を使う。
        color: getDepartmentAppearance(shift.department.code, shift.department.name).color,
      });
      payloads.set(shift.id, {
        kind: 'shift',
        shift,
        includesMe: containsInstructorAssignment(shift, myInstructorId),
      });
    }
  }
  return { month, events, payloads };
}

/**
 * 月ごとの AgendaView を並べる一覧。
 * memo 化して、日付通知や印刷ダイアログなど入力が変わらない親の再描画では更新しない。
 */
const AgendaDayList = memo(function AgendaDayList({
  days,
  myInstructorId,
}: {
  days: ShiftAgendaDay[];
  myInstructorId: string | null;
}) {
  const weatherByDate = useWeatherByDate();
  const monthEvents = useMemo(
    () =>
      Array.from(groupDaysByMonth(days), ([month, monthDays]) =>
        buildMonthEvents(month, monthDays, myInstructorId, weatherByDate),
      ),
    [days, myInstructorId, weatherByDate],
  );

  return (
    <Stack gap="sm">
      {monthEvents.map(({ month, events, payloads }) => (
        <Fragment key={month}>
          <MonthHeader month={month} />
          <AgendaView
            rangeStart={`${month}-01`}
            rangeEnd={lastDateOfMonth(month)}
            events={events}
            mode="static"
            dateHeaderFormat={(date) => shortDateLabel(date.slice(0, 10))}
            styles={{ agendaViewHeader: { display: 'none' } }}
            classNames={{
              agendaView: classes.agendaView,
              agendaViewDateGroup: classes.agendaDateGroup,
            }}
            renderEvent={(event, props) => {
              // 同じ月の Map から ID で引く。見つからないイベントは描画しない（RenderEvent は要素を要求するため空の Fragment）
              const payload = payloads.get(event.id);
              if (!payload) {
                return <Fragment />;
              }
              if (payload.kind === 'weather') {
                // 天気行は開閉だけの行のため、AgendaView の click 等は引き継がず見た目の props だけ使う
                return (
                  <Box className={props.className} style={props.style}>
                    <WeatherDayRow day={payload.day} />
                  </Box>
                );
              }
              return (
                <UnstyledButton
                  {...props}
                  data-agenda-date={payload.shift.date}
                  data-agenda-day-color={getCalendarDayColor(payload.shift.date)}
                  display="block"
                  w="100%"
                >
                  <Box
                    className={classes.eventBody}
                    data-includes-me={payload.includesMe || undefined}
                  >
                    <Box
                      className={classes.departmentBar}
                      bg={
                        getDepartmentAppearance(
                          payload.shift.department.code,
                          payload.shift.department.name,
                        ).color
                      }
                    />
                    <ShiftAttendeeRow shift={payload.shift} myInstructorId={myInstructorId} />
                  </Box>
                </UnstyledButton>
              );
            }}
          />
        </Fragment>
      ))}
    </Stack>
  );
});

function MonthHeader({ month }: { month: string }) {
  return (
    <Text fw={700} size="sm" className={classes.monthHeader}>
      {month.replace('-', '年')}月
    </Text>
  );
}

function mergeAgendaDays(days: ShiftAgendaDay[]): ShiftAgendaDay[] {
  const byDate = new Map<string, ShiftAgendaDay>();
  for (const day of days) {
    if (!byDate.has(day.date)) {
      byDate.set(day.date, day);
    }
  }
  return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
}
