/** 週次の LINE 配信で使うキューのバインディングを、テスト用の Worker の型に足す。 */
declare namespace Cloudflare {
  interface Env {
    WEEKLY_SCHEDULE_PREPARE_QUEUE: import('@cloudflare/workers-types').Queue;
    WEEKLY_SCHEDULE_SEND_QUEUE: import('@cloudflare/workers-types').Queue;
  }
}
