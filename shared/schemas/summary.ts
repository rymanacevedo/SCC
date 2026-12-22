import { z } from '../zod.ts';
import { maxText, USER_LIMITS } from './limits.ts';

export const SummarySchema = z.object({
  summary: z
    .string()
    .check(
      z.minLength(50, 'Summary should be at least 50 characters'),
      maxText('Summary', USER_LIMITS.summary.summary),
    ),
});
