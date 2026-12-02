import type { messagingApi } from '@line/bot-sdk';

/**
 * LINE Messaging API に送るメッセージの型。
 * 公式 SDK の生成型を型の窓口としてここから再公開する（型 import のみでバンドルには含まれない）。
 */

/** テキスト内で書式を分ける部分 */
export type FlexSpan = messagingApi.FlexSpan;

/** Flex のテキスト要素 */
export type FlexText = messagingApi.FlexText;

/** Flex の区切り線 */
export type FlexSeparator = messagingApi.FlexSeparator;

/** Flex のボックス要素 */
export type FlexBox = messagingApi.FlexBox;

/** ボックスに配置できる要素 */
export type FlexComponent = messagingApi.FlexComponent;

/** Flex のカード。単体、またはカルーセルの1枚として送る */
export type FlexBubble = messagingApi.FlexBubble;

/** 返信で送るメッセージ */
export type LineMessage = messagingApi.TextMessage | messagingApi.FlexMessage;
