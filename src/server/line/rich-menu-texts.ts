/**
 * 公開スクリプトから Node.js で直接読み込むため、他のモジュールを import しない。
 */

/** インストラクター用リッチメニューの送信文言。 */
export const INSTRUCTOR_MENU_TEXTS = {
  teamSchedule: '全体の予定',
  mySchedule: '個人の予定',
  announcements: 'お知らせ',
} as const;

/** インストラクター用メニューの送信文言。 */
export type InstructorMenuText = (typeof INSTRUCTOR_MENU_TEXTS)[keyof typeof INSTRUCTOR_MENU_TEXTS];

/**
 * テキストがインストラクター用メニューの文言と完全一致するか判定する。
 * @param text 判定するテキスト
 * @returns メニュー文言と一致する場合は `true`
 */
export function isInstructorMenuText(text: string): text is InstructorMenuText {
  return Object.values(INSTRUCTOR_MENU_TEXTS).some((menuText) => menuText === text);
}
