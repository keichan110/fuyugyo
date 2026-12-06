import { HTTPException } from 'hono/http-exception';
import { validator } from 'hono/validator';
import type { ZodType } from 'zod';

import { departmentCodeSchema, type DepartmentCode } from '@/features/departments/schema';

/** Zod スキーマで JSON 本文を検証し、失敗時は共通の 400 応答を返す。 */
export function jsonBody<T extends ZodType>(schema: T) {
  return validator('json', (value, c) => {
    const parsed = schema.safeParse(value);
    if (!parsed.success) return c.json({ message: parsed.error.message }, 400);
    return parsed.data;
  });
}

/** Zod スキーマでクエリパラメーターを検証し、失敗時は共通の 400 応答を返す。 */
export function queryParams<T extends ZodType>(schema: T) {
  return validator('query', (value, c) => {
    const parsed = schema.safeParse(value);
    if (!parsed.success) return c.json({ message: parsed.error.message }, 400);
    return parsed.data;
  });
}

/** 部門コードを検証し、不正な値なら共通の 400 エラーを投げる。 */
export function parseDepartmentCode(value: string | undefined): DepartmentCode {
  const parsed = departmentCodeSchema.safeParse(value);
  if (!parsed.success) {
    throw new HTTPException(400, { message: 'Invalid department code' });
  }
  return parsed.data;
}
