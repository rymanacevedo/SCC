import { describe, expect, test } from 'bun:test';
import { z } from './zod.ts';

describe('shared/zod wrapper', () => {
  test('exports the Zod Mini z binding for public schema operations', () => {
    const schema = z.object({
      name: z.string().check(z.minLength(3)),
    });
    expect(schema.parse({ name: 'Ada' })).toEqual({ name: 'Ada' });
    expect(schema.safeParse({ name: 'Al' }).success).toBe(false);
  });

  test('configures the English locale for validation messages', () => {
    const typeFailure = z.string().safeParse(123);
    expect(typeFailure.success).toBe(false);
    expect(typeFailure.error?.issues[0]?.message).toBe(
      'Invalid input: expected string, received number',
    );

    const lengthFailure = z.string().check(z.minLength(3)).safeParse('a');
    expect(lengthFailure.success).toBe(false);
    expect(lengthFailure.error?.issues[0]?.message).toBe(
      'Too small: expected string to have >=3 characters',
    );
  });
});
