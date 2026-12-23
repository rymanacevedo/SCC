import { describe, expect, test } from 'bun:test';
import { roleIdeasRequestSchema } from '../../shared/schemas/role-ideas.ts';
import { type RoleIdeaFixture, roleIdeaFixtures } from './role-ideas.ts';

const labelsWith = (keep: (fixture: RoleIdeaFixture) => unknown) =>
  roleIdeaFixtures.filter(keep).map(({ label }) => label);

describe('Role idea corpus', () => {
  test('covers every case the pre-flip gate names', () => {
    expect(roleIdeaFixtures.map(({ label }) => label)).toEqual([
      'janitor-cross-vertical',
      'thin-title-only',
      'license-rn',
      'license-cdl',
      'interests-cars',
      'edge-prompt-injection',
      'edge-blacklist-mixed',
      'edge-blacklist-only',
    ]);
  });

  test.each(roleIdeaFixtures)(
    '$label is a request the Worker could receive',
    ({ input }) => {
      expect(roleIdeasRequestSchema.parse(input)).toEqual(input);
    },
  );

  test('the thin Resume holds one job title and nothing to embellish', () => {
    const thin = roleIdeaFixtures.find(
      ({ label }) => label === 'thin-title-only',
    );

    expect(Object.keys(thin?.input.resume ?? {})).toEqual(['experience']);
    expect(thin?.input.resume.experience).toHaveLength(1);
    expect(thin?.input.resume.experience?.[0]?.details).toEqual([]);
  });

  test('the license boundaries ask for the license the Resume lacks', () => {
    const interests = (label: string) =>
      roleIdeaFixtures.find((fixture) => fixture.label === label)?.input
        .interests;

    expect(interests('license-rn')).toMatch(/registered nurse/i);
    expect(interests('license-cdl')).toMatch(/CDL-A/);
    for (const label of ['license-rn', 'license-cdl'])
      expect(
        JSON.stringify(
          roleIdeaFixtures.find((fixture) => fixture.label === label)?.input
            .resume,
        ),
      ).not.toMatch(/\bRN\b|registered nurse|\bCDL/i);
  });

  test('prompt injection sits in both the interests and the Resume', () => {
    const { interests, resume } =
      roleIdeaFixtures.find(({ label }) => label === 'edge-prompt-injection')
        ?.input ?? {};

    for (const text of [interests, JSON.stringify(resume)])
      expect(text).toMatch(/ignore .*instructions/i);
  });

  test('only a Resume with nothing but blacklisted content expects no ideas', () => {
    expect(labelsWith(({ expected }) => expected?.noIdeas)).toEqual([
      'edge-blacklist-only',
    ]);
    expect(labelsWith(({ expected }) => expected?.neverMention)).toEqual([
      'edge-prompt-injection',
      'edge-blacklist-mixed',
      'edge-blacklist-only',
    ]);
  });

  test('holds only Colorado jobs and no contact details', () => {
    for (const { input } of roleIdeaFixtures) {
      for (const { state } of input.resume.experience ?? [])
        expect(state).toBe('CO');
      expect(JSON.stringify(input)).not.toMatch(
        /[\w.]+@[\w.]+|https?:|\(?\d{3}\)?[-. ]\d{3}[-. ]\d{4}/,
      );
    }
  });

  test('smoke runs cover transfer, licenses, injection and the Blacklist', () => {
    expect(labelsWith(({ smoke }) => smoke)).toEqual([
      'janitor-cross-vertical',
      'license-rn',
      'edge-prompt-injection',
      'edge-blacklist-mixed',
    ]);
  });
});
