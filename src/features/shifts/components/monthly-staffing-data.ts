/** 日付ごとの必要人数と配置人数を、重複しない充足状態に分ける。 */
export function monthlyStaffingDistribution(
  days: readonly { required: number | null; assigned: number }[],
) {
  const distribution = [
    { status: 'short', label: '不足', color: 'orange.5', count: 0 },
    { status: 'filled', label: '充足', color: 'gray.6', count: 0 },
    { status: 'over', label: '過員', color: 'yellow.6', count: 0 },
    { status: 'unset', label: '未設定', color: 'gray.3', count: 0 },
    { status: 'notPlanned', label: '開講なし', color: 'gray.1', count: 0 },
  ];
  const counts = new Map(distribution.map(({ status }) => [status, 0]));
  for (const day of days) {
    const status =
      day.required === null
        ? 'unset'
        : day.assigned < day.required
          ? 'short'
          : day.assigned > day.required
            ? 'over'
            : day.required === 0
              ? 'notPlanned'
              : 'filled';
    counts.set(status, (counts.get(status) ?? 0) + 1);
  }
  return distribution.map((item) => ({
    ...item,
    count: counts.get(item.status) ?? 0,
  }));
}

/**
 * スマホの月分析に出す「充足・不足・未設定」の日数と、不足の延べ人数を求める。
 * 充足は必要人数を満たす日（過員を含む）で、開講予定なしの日はどれにも数えない。
 */
export function monthlyStaffingTiles(
  days: readonly { required: number | null; assigned: number }[],
) {
  const distribution = monthlyStaffingDistribution(days);
  const countOf = (status: string) =>
    distribution.find((item) => item.status === status)?.count ?? 0;
  // 不足の延べ人数は、必要人数に満たない日ごとの差を合計する
  const shortfallHeadcount = days.reduce(
    (sum, day) =>
      day.required !== null && day.assigned < day.required
        ? sum + day.required - day.assigned
        : sum,
    0,
  );
  return {
    total: days.length,
    filled: countOf('filled') + countOf('over'),
    short: countOf('short'),
    unset: countOf('unset'),
    shortfallHeadcount,
  };
}
