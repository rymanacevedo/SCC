import { describe, expect, test } from 'bun:test';
import { dataFor } from '../../test/validation.ts';
import { worstCaseResume } from '../../test/worst-case-resume.ts';
import {
  SAVE_REQUEST_SIZE,
  SUPERSEDED_SAVE_ID_LIMIT,
  saveIdsSchema,
  signInEmailSchema,
} from './timeline.ts';
import { UserSchema } from './user.ts';

describe('Sign-in email', () => {
  test('is trimmed and lower-cased, keeping + subaddresses and dots', () => {
    expect(
      dataFor(signInEmailSchema, '  Ada.Love.Lace+Resume@Example.COM \n'),
    ).toBe('ada.love.lace+resume@example.com');
    expect(dataFor(signInEmailSchema, 'a.d.a@example.com')).not.toBe(
      dataFor(signInEmailSchema, 'ada@example.com'),
    );
  });

  test('holds at most 254 characters once canonical', () => {
    const domain = `@${'y'.repeat(63)}.${'z'.repeat(63)}.${'w'.repeat(61)}`;
    const longest = `${'x'.repeat(64)}${domain}`;
    expect(longest).toHaveLength(254);
    expect(dataFor(signInEmailSchema, `  ${longest.toUpperCase()}  `)).toBe(
      longest,
    );
    expect(signInEmailSchema.safeParse(`x${longest}`).success).toBe(false);
  });

  test.each([[''], ['   '], ['ada'], ['ada@'], ['ada@example'], [42], [null]])(
    'rejects %p',
    (value) => {
      expect(signInEmailSchema.safeParse(value).success).toBe(false);
    },
  );
});

describe('Save identifiers', () => {
  const id = 'x'.repeat(64);

  test('hold at most 64 characters each', () => {
    const ids = {
      saveId: id,
      previousSaveId: id,
      supersededSaveIds: [id],
      baseVersionId: id,
    };
    expect(dataFor(saveIdsSchema, ids)).toEqual(ids);
    for (const [field, value] of <[string, unknown][]>[
      ['saveId', `${id}x`],
      ['previousSaveId', `${id}x`],
      ['supersededSaveIds', [`${id}x`]],
      ['baseVersionId', `${id}x`],
    ])
      expect(saveIdsSchema.safeParse({ ...ids, [field]: value }).success).toBe(
        false,
      );
  });

  test('name one previous save and at most 8 older superseded saves', () => {
    expect(SUPERSEDED_SAVE_ID_LIMIT).toBe(8);
    const ids = (count: number) =>
      Array.from({ length: count }, (_, index) => `save-${index}`);
    expect(
      saveIdsSchema.safeParse({
        saveId: 'k',
        previousSaveId: 'p',
        supersededSaveIds: ids(8),
      }).success,
    ).toBe(true);
    expect(
      saveIdsSchema.safeParse({ saveId: 'k', supersededSaveIds: ids(9) })
        .success,
    ).toBe(false);
  });

  test('need a saveId; a first save has no previous save or base version', () => {
    expect(dataFor(saveIdsSchema, { saveId: 'save-1' })).toEqual({
      saveId: 'save-1',
    });
    expect(saveIdsSchema.safeParse({}).success).toBe(false);
    for (const [field, value] of <[string, unknown][]>[
      ['saveId', ''],
      ['previousSaveId', ''],
      ['previousSaveId', ['k1']],
      ['supersededSaveIds', ['']],
      ['baseVersionId', ''],
    ])
      expect(
        saveIdsSchema.safeParse({ saveId: 'save-1', [field]: value }).success,
      ).toBe(false);
  });
});

describe('Save request size', () => {
  test('counts every capped string in the largest valid Resume', () => {
    const resume = worstCaseResume();
    expect(UserSchema.safeParse(resume).success).toBe(true);
    expect(SAVE_REQUEST_SIZE.stringLength).toBe(49_802 + (3 + 8) * 64);
  });

  test('covers the JSON structure around those strings', () => {
    const empty = JSON.stringify(worstCaseResume('')).replaceAll(
      'Some College',
      '',
    );
    expect(SAVE_REQUEST_SIZE.structureBytes).toBeGreaterThanOrEqual(
      empty.length,
    );
    expect(SAVE_REQUEST_SIZE.structureBytes).toBeLessThan(4096);
  });
});
