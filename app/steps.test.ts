import { expect, test } from 'bun:test';
import { summaryUser } from '../test/builder-fixtures.ts';
import {
  builderNav,
  continuePath,
  guardInitialUrl,
  guardStep,
  type StepId,
  steps,
} from './steps.ts';
import type { User } from './user.ts';

test('Previous goes back one Step, and a Hub page goes back to the previous Section', () => {
  const previous = Object.fromEntries(
    steps.map((step) => [
      step.path,
      builderNav(step.id, new URL(`https://scc.example${step.path}`), {})
        .previous,
    ]),
  );
  expect(previous).toEqual({
    '/info': '/',
    '/experience': '/info',
    '/experience-entry': '/experience',
    '/experience-summary': '/info',
    '/education-level': '/experience-summary',
    '/education': '/education-level',
    '/education-entry': '/education',
    '/education-summary': '/experience-summary',
    '/skills': '/education-summary',
    '/summary': '/skills',
    '/finish-up': '/summary',
    '/resume': '/finish-up',
  });
});

test('Previous from the start of a Section with entries goes to its Hub page', () => {
  const previous = (path: string, user: User) =>
    builderNav(
      steps.find((step) => step.path === path)!.id,
      new URL(`https://scc.example${path}`),
      user,
    ).previous;
  expect(previous('/experience', summaryUser)).toBe('/experience-summary');
  expect(previous('/experience', { ...summaryUser, experience: [] })).toBe(
    '/info',
  );
  expect(previous('/education-level', summaryUser)).toBe('/education-summary');
  expect(previous('/education-level', { ...summaryUser, education: [] })).toBe(
    '/experience-summary',
  );
  expect(previous('/experience-summary', summaryUser)).toBe('/info');
  expect(previous('/education-summary', summaryUser)).toBe(
    '/experience-summary',
  );
  expect(previous('/experience-entry', summaryUser)).toBe('/experience');
  expect(previous('/skills', summaryUser)).toBe('/education-summary');
});

test('continuing goes to the next Step unless the next Section already has entries', () => {
  const { education: _education, ...withoutEducation } = summaryUser;
  expect(continuePath('experience-summary', withoutEducation)).toBe(
    '/education-level',
  );
  expect(
    continuePath('experience-summary', { ...summaryUser, education: [] }),
  ).toBe('/education-level');
  expect(continuePath('experience-summary', summaryUser)).toBe(
    '/education-summary',
  );
  expect(continuePath('education-level', summaryUser)).toBe('/education');
  expect(continuePath('experience', summaryUser)).toBe('/experience-entry');
  expect(continuePath('info', summaryUser)).toBe('/experience-summary');
  expect(continuePath('info', { info: summaryUser.info })).toBe('/experience');
  expect(continuePath('resume', summaryUser)).toBe('/');
  expect(continuePath('unknown' as StepId, summaryUser)).toBe('/');
});

test('every Step has a distinct id', () => {
  const ids = steps.map((step) => step.id);
  expect(new Set(ids).size).toBe(ids.length);
});

test('a Step redirects to the first unmet prerequisite', () => {
  expect(guardStep('summary', {})).toBe('/info');
  expect(guardStep('summary', { info: summaryUser.info })).toBe('/experience');
  expect(guardStep('summary', summaryUser)).toBeUndefined();
});

test('builderNav validates same-origin root-relative Revisit paths', () => {
  for (const value of [
    '//evil',
    'https://scc.example/resume',
    '/\\evil',
    '/\n/evil',
    'resume',
  ]) {
    expect(
      builderNav(
        'summary',
        new URL(
          `https://scc.example/summary?returnUrl=${encodeURIComponent(value)}`,
        ),
        {},
      ).returnUrl,
    ).toBeUndefined();
  }
  expect(
    builderNav(
      'summary',
      new URL('https://scc.example/summary?returnUrl=%2Ffinish-up%3Fx%3D1'),
      {},
    ).returnUrl,
  ).toBe('/finish-up?x=1');
});

test('initial deep links use the same prerequisite guard and leave non-builder URLs alone', () => {
  expect(
    guardInitialUrl(new URL('https://scc.example/summary'), {}, {}, [
      'info',
      'summary',
    ]),
  ).toBe('/info');
  expect(
    guardInitialUrl(new URL('https://scc.example/summary'), summaryUser, {}, [
      'info',
      'summary',
    ]),
  ).toBeUndefined();
  expect(
    guardInitialUrl(new URL('https://scc.example/'), {}, {}, [
      'info',
      'summary',
    ]),
  ).toBeUndefined();
});

test('Experience entry reload resolves committed identity and unknown ids to the Hub', () => {
  expect(
    guardInitialUrl(
      new URL('https://scc.example/experience-entry?jobId=job-1'),
      summaryUser,
      {},
      ['experience-entry'],
    ),
  ).toBeUndefined();
  expect(
    guardInitialUrl(
      new URL('https://scc.example/experience-entry?jobId=missing'),
      summaryUser,
      {},
      ['experience-entry'],
    ),
  ).toBe('/experience-summary');
});
