import type { LineMessage } from '@/server/line/message';

/** メンバー向けガイドのパス */
const MEMBER_GUIDE_PATH = '/manual/member/';

/**
 * 初回の友だち追加に返信する使い方ガイドのメッセージを作る。
 * URL は LINE 内でも開けるよう、`APP_URL` に基づく絶対 URL にする。
 *
 * @param appUrl - アプリのベース URL（`APP_URL`）
 * @returns テキストメッセージ
 */
export function buildFollowGuideMessage(appUrl: string): LineMessage {
  const guideUrl = new URL(MEMBER_GUIDE_PATH, appUrl).href;
  return {
    type: 'text',
    text: [
      'fuyugyōの友だち追加ありがとうございます。',
      '',
      '初めて使う方は、管理者から届いた招待リンクを開いてください。',
      '',
      '初回ログインの手順や、勤務予定の確認・シフト希望の出し方は、こちらからご覧いただけます。',
      '',
      '▼ fuyugyōの使い方',
      guideUrl,
    ].join('\n'),
  };
}
