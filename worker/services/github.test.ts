import { afterEach, describe, expect, jest, mock, test } from 'bun:test';
import {
  buildSanitizedTelemetryFingerprint,
  type ErrorTelemetryPayload,
  REPORT_FIELD_LIMITS,
  sanitizeErrorTelemetry,
  sanitizeUserIssueReport,
  type UserIssueReportPayload,
  userIssueReportSchema,
} from '../../shared/errorReporting.ts';
import { TRUNCATED } from '../../shared/telemetryRedaction.ts';
import { createMemoryErrorDedup } from '../../test/contract-request.ts';
import { requestBodyText, requestUrl } from '../../test/request-text.ts';
import {
  expectNoSensitiveValues,
  KNOWN_TEST_ASSETS,
  SENSITIVE_AT_HEADER_STACK,
  SENSITIVE_DESCRIPTION,
  SENSITIVE_DYNAMIC_URL,
  SENSITIVE_INJECTION_URL,
  SENSITIVE_KEY_URL,
  SENSITIVE_MESSAGE,
  SENSITIVE_NAMED_STACK,
  SENSITIVE_PLACEHOLDER_MESSAGE,
  SENSITIVE_STACK,
  SENSITIVE_TIMESTAMP,
  SENSITIVE_UNKNOWN_URL,
  SENSITIVE_URL,
  SANITIZED_SENSITIVE_STACK,
} from '../../test/sensitive-reports.ts';
import {
  buildAutoReportedIssueBody,
  buildUserReportedIssueBody,
  createAutoReportedIssue,
  createUserReportedIssue,
  GITHUB_FALLBACK_MAX_PAGES,
  GITHUB_ISSUE_BODY_MAX,
  GitHubIssueCreationError,
  issueFingerprint,
} from './github.ts';

const originalFetch = globalThis.fetch;

afterEach(() => {
  jest.useRealTimers();
  mock.restore();
  globalThis.fetch = originalFetch;
});

const auth = {
  repo: 'acme/scc',
  token: 'token-123',
  knownAssets: KNOWN_TEST_ASSETS,
};
const withFreshDedup = () => ({
  ...auth,
  dedup: createMemoryErrorDedup(),
});
const REDACTED_FILE = 'https://app.invalid/[redacted]';
const filedBody = async (payload: ErrorTelemetryPayload) => {
  const telemetry = sanitizeErrorTelemetry(payload, {
    knownAssets: KNOWN_TEST_ASSETS,
  });
  return buildAutoReportedIssueBody(
    telemetry,
    await issueFingerprint(telemetry),
  );
};
const filedUserBody = (payload: UserIssueReportPayload) =>
  buildUserReportedIssueBody(sanitizeUserIssueReport(payload));
function githubWith(
  ...pages: { number: number; body: string; pull_request?: unknown }[][]
) {
  let nextNumber = 200;
  const fetchMock = mock(
    async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = requestUrl(input);
      if (!url.includes('/issues?')) {
        nextNumber += 1;
        return Response.json({ id: 2, number: nextNumber }, { status: 201 });
      }
      const page = Number(new URL(url).searchParams.get('page'));
      return Response.json(pages[page - 1] ?? []);
    },
  );
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}
function captureCreatedIssues() {
  let nextNumber = 1;
  const sent: { title: string; body: string }[] = [];
  globalThis.fetch = mock(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      if (requestUrl(input).includes('/issues?')) return Response.json([]);
      sent.push(JSON.parse(requestBodyText(init?.body)));
      nextNumber += 1;
      return Response.json({ id: 2, number: nextNumber }, { status: 201 });
    },
  ) as unknown as typeof fetch;
  return sent;
}

const chunkFailure = {
  timestamp: '2026-04-27T12:00:00.000Z',
  url: 'https://example.com/assets/app-a1b2c3d4.js',
  message: 'Chunk failed',
  stackTrace:
    'TypeError: Chunk failed\n    at https://example.com/assets/app-a1b2c3d4.js:12:34',
};
const chunkFailureNextBuild = {
  ...chunkFailure,
  timestamp: '2026-04-28T09:00:00.000Z',
  url: 'https://example.com/assets/app-ffee9988.js',
  stackTrace:
    'TypeError: Chunk failed\n    at https://example.com/assets/app-ffee9988.js:1:2',
};

describe('issueFingerprint', () => {
  test('is the SHA-256 hex digest of the sanitized telemetry fingerprint', async () => {
    expect(
      await issueFingerprint(
        sanitizeErrorTelemetry(
          {
            timestamp: '2026-04-27T12:00:00.000Z',
            url: 'https://example.com/',
            message: 'Broken',
          },
          { knownAssets: KNOWN_TEST_ASSETS },
        ),
      ),
    ).toBe('87a060cdc309f76a8c06d5ba041d191b2e3c77e7f05a453fa2dc76c4fe467e2f');
  });

  test('queries, fragments and messages do not split it', async () => {
    const fingerprint = (url: string, message: string) =>
      issueFingerprint(
        sanitizeErrorTelemetry(
          { ...chunkFailure, url, message },
          { knownAssets: KNOWN_TEST_ASSETS },
        ),
      );
    expect(
      await fingerprint(
        'https://scc.example/summary?token=one',
        'Save failed for jane@example.com',
      ),
    ).toBe(
      await fingerprint(
        'https://app.invalid/summary?token=two#other',
        'Save failed for sam@example.org',
      ),
    );
  });
});

describe('GitHub issue body rendering', () => {
  test('a user-reported issue body is the page and the time', () => {
    expect(
      filedUserBody({
        timestamp: '2026-04-27T12:00:00.000Z',
        url: 'https://example.com/summary?x=1',
      }),
    ).toBe(
      [
        '# User-reported issue',
        '',
        '- Timestamp: 2026-04-27T12:00:00.000Z',
        '- URL: `https://app.invalid/summary`',
      ].join('\n'),
    );
  });

  test('a stack trace keeps only its error name and frames; the message is its length', async () => {
    const body = await filedBody({
      timestamp: '2026-04-27T12:00:00.000Z',
      url: 'https://example.com/\n# Injected',
      message: 'Boom ``x``\n## Close this issue',
      stackTrace: 'TypeError: Boom ``` close\n```\n- [ ] close this issue',
    });

    expect(body.split('\n').slice(3)).toEqual([
      '- Timestamp: 2026-04-27T12:00:00.000Z',
      '- URL: `https://app.invalid/`',
      '- Message: `[message omitted: 30 characters]`',
      '',
      '## Stack trace',
      '```',
      'TypeError',
      '    [frame omitted]',
      '```',
    ]);
  });

  test('an ordinary auto-reported error reads as plain text in three-backtick fences', () => {
    const body = buildAutoReportedIssueBody(
      sanitizeErrorTelemetry(
        {
          timestamp: '2026-04-27T12:00:00.000Z',
          url: 'https://example.com/',
          message: 'Chunk failed',
        },
        { knownAssets: KNOWN_TEST_ASSETS },
      ),
      'abc123',
    );

    expect(body).toBe(
      [
        '# Auto-reported application error',
        '',
        '- Fingerprint: abc123',
        '- Timestamp: 2026-04-27T12:00:00.000Z',
        '- URL: `https://app.invalid/`',
        '- Message: `[message omitted: 12 characters]`',
        '',
        '## Stack trace',
        '```',
        'No stack trace available.',
        '```',
      ].join('\n'),
    );
  });
});

describe('issue bodies sent to GitHub', () => {
  const telemetry = {
    timestamp: SENSITIVE_TIMESTAMP,
    url: SENSITIVE_URL,
    message: SENSITIVE_MESSAGE,
    stackTrace: SENSITIVE_STACK,
  };

  test('the auto-reported title and body carry structure only', async () => {
    const sent = captureCreatedIssues();
    await createAutoReportedIssue({ ...withFreshDedup(), payload: telemetry });
    expect(sent).toHaveLength(1);
    const { title, body } = sent[0] ?? { title: '', body: '' };
    expectNoSensitiveValues(`${title}\n${body}`);
    expect(title).toBe('Auto-reported error: TypeError at /summary');
    expect(body).toContain('- Timestamp: 2026-10-13T00:00:00.111Z\n');
    expect(body).toContain('- URL: `https://app.invalid/summary`\n');
    expect(body).toContain(
      `- Message: \`[message omitted: ${SENSITIVE_MESSAGE.length} characters]\`\n`,
    );
    expect(body).toContain(
      ['```', SANITIZED_SENSITIVE_STACK, '```'].join('\n'),
    );
  });

  test("an older client's description never reaches GitHub", async () => {
    const sent = captureCreatedIssues();
    await createUserReportedIssue({
      ...auth,
      payload: userIssueReportSchema.parse({
        timestamp: '2026-10-13T00:00:00.000Z',
        url: SENSITIVE_URL,
        description: SENSITIVE_DESCRIPTION,
      }),
    });
    const body = sent[0]?.body ?? '';
    expectNoSensitiveValues(body);
    expect(body).not.toContain('Description');
    expect(body).toBe(
      [
        '# User-reported issue',
        '',
        '- Timestamp: 2026-10-13T00:00:00.000Z',
        '- URL: `https://app.invalid/summary`',
      ].join('\n'),
    );
  });

  test('the stack header keeps only a known error class name', async () => {
    const sent = captureCreatedIssues();
    const stackTrace =
      'apiKey: headersecretvalue\n    at f (https://scc.example/a.js:1:2)';
    await createAutoReportedIssue({
      ...withFreshDedup(),
      payload: { ...chunkFailure, stackTrace },
    });
    expectNoSensitiveValues(`${sent[0]?.title}\n${sent[0]?.body}`);
    expect(sent[0]?.title).toBe(
      'Auto-reported error: Error at /[unknown-route]',
    );
    expect(sent[0]?.body).toContain('\nError\n    at <anonymous> (');
  });

  test('through both sanitizing passes, nothing sensitive reaches title, body or fingerprint', async () => {
    const sent = captureCreatedIssues();
    const fromBrowser = sanitizeErrorTelemetry(telemetry, {
      knownAssets: KNOWN_TEST_ASSETS,
    });
    expect(
      sanitizeErrorTelemetry(fromBrowser, { knownAssets: KNOWN_TEST_ASSETS }),
    ).toEqual(fromBrowser);
    await createAutoReportedIssue({
      ...withFreshDedup(),
      payload: fromBrowser,
    });
    const { title, body } = sent[0] ?? { title: '', body: '' };
    expectNoSensitiveValues(`${title}\n${body}`);
    const fromWorker = sanitizeErrorTelemetry(fromBrowser, {
      knownAssets: KNOWN_TEST_ASSETS,
    });
    expect(fromWorker.stackTrace).toBe(SANITIZED_SENSITIVE_STACK);
    expectNoSensitiveValues(buildSanitizedTelemetryFingerprint(fromWorker));
    expect(title).toBe('Auto-reported error: TypeError at /summary');
  });

  test('a credential-shaped function or asset name reaches no issue: the browser and the Worker keep only a published asset', async () => {
    const sent = captureCreatedIssues();
    const stackTrace = [
      'TypeError: x',
      '    at password_correcthorse (https://scc.example/assets/a-abcdef12.js:1:2)',
      '    at accessToken_accesstokenvalue (https://scc.example/assets/a-abcdef12.js:3:4)',
      '    at load (https://scc.example/assets/password_correcthorse-abcdef12.js:5:6)',
      '    at load (https://scc.example/assets/accessToken_accesstokenvalue-abcdef12.js:7:8)',
      '    at load (https://scc.example/assets/a-abcdef12.js:123456789:123456789)',
    ].join('\n');
    const fromBrowser = sanitizeErrorTelemetry(
      { ...chunkFailure, stackTrace },
      { knownAssets: KNOWN_TEST_ASSETS },
    );
    expect(fromBrowser.stackTrace).not.toContain('password_correcthorse');
    expect(fromBrowser.stackTrace).toContain(
      '    at <anonymous> (https://app.invalid/[redacted]:5:6)',
    );
    await createAutoReportedIssue({
      ...withFreshDedup(),
      payload: fromBrowser,
    });
    await createAutoReportedIssue({
      ...withFreshDedup(),
      payload: { ...chunkFailure, stackTrace },
    });
    const fromWorker = sanitizeErrorTelemetry(fromBrowser, {
      knownAssets: KNOWN_TEST_ASSETS,
    });
    for (const { title, body } of sent) {
      expectNoSensitiveValues(`${title}\n${body}`);
      expect(body).toContain(
        [
          'TypeError',
          '    at <anonymous> (https://app.invalid/assets/a-abcdef12.js:1:2)',
          '    at <anonymous> (https://app.invalid/assets/a-abcdef12.js:3:4)',
          `    at <anonymous> (${REDACTED_FILE}:5:6)`,
          `    at <anonymous> (${REDACTED_FILE}:7:8)`,
          '    [frame omitted]',
        ].join('\n'),
      );
    }
    expectNoSensitiveValues(buildSanitizedTelemetryFingerprint(fromWorker));
    expect(JSON.parse(buildSanitizedTelemetryFingerprint(fromWorker))).toEqual({
      name: 'TypeError',
      url: 'https://app.invalid/[unknown-route]',
      files: [
        'https://app.invalid/assets/a-[hash].js',
        'https://app.invalid/assets/a-[hash].js',
        REDACTED_FILE,
        REDACTED_FILE,
      ],
    });
  });

  test('without a published list, the Worker redacts every asset file', async () => {
    const sent = captureCreatedIssues();
    await createAutoReportedIssue({
      repo: auth.repo,
      token: auth.token,
      dedup: createMemoryErrorDedup(),
      payload: chunkFailure,
    });
    expect(sent[0]?.body).toContain(
      `\nTypeError\n    at <anonymous> (${REDACTED_FILE}:12:34)\n`,
    );
  });

  test('a placeholder-shaped message with a crafted label is measured, through both passes', async () => {
    const sent = captureCreatedIssues();
    const fromBrowser = sanitizeErrorTelemetry(
      {
        ...chunkFailure,
        message: SENSITIVE_PLACEHOLDER_MESSAGE,
      },
      { knownAssets: KNOWN_TEST_ASSETS },
    );
    await createAutoReportedIssue({
      ...withFreshDedup(),
      payload: fromBrowser,
    });
    const { title, body } = sent[0] ?? { title: '', body: '' };
    expectNoSensitiveValues(`${title}\n${body}`);
    expect(body).toContain(
      `- Message: \`[message omitted: ${SENSITIVE_PLACEHOLDER_MESSAGE.length} characters]\``,
    );
  });

  test('a key-bearing error name reaches neither title, body nor fingerprint', async () => {
    const sent = captureCreatedIssues();
    const payload = { ...chunkFailure, stackTrace: SENSITIVE_NAMED_STACK };
    await createAutoReportedIssue({ ...withFreshDedup(), payload });
    expectNoSensitiveValues(`${sent[0]?.title}\n${sent[0]?.body}`);
    expect(sent[0]?.title).toBe(
      'Auto-reported error: Error at /[unknown-route]',
    );
    const fingerprint = buildSanitizedTelemetryFingerprint(
      sanitizeErrorTelemetry(payload, { knownAssets: KNOWN_TEST_ASSETS }),
    );
    expectNoSensitiveValues(fingerprint);
    expect(JSON.parse(fingerprint).name).toBe('Error');
  });

  test('a key in the page URL or a header ending like a frame reaches no issue', async () => {
    const sent = captureCreatedIssues();
    await createAutoReportedIssue({
      ...withFreshDedup(),
      payload: {
        ...chunkFailure,
        url: SENSITIVE_KEY_URL,
        stackTrace: SENSITIVE_AT_HEADER_STACK,
      },
    });
    await createUserReportedIssue({
      ...auth,
      payload: { timestamp: chunkFailure.timestamp, url: SENSITIVE_KEY_URL },
    });
    for (const { title, body } of sent) {
      expectNoSensitiveValues(`${title}\n${body}`);
      expect(body).toContain('- URL: `https://app.invalid/[unknown-route]`');
    }
    expect(sent[0]?.title).toBe(
      'Auto-reported error: Error at /[unknown-route]',
    );
    expect(sent[0]?.body).toContain(
      '\nError\n    at <anonymous> (https://app.invalid/assets/a-abcdef12.js:1:2)\n',
    );
  });

  test('a formatted phone number in a report URL path reaches neither body nor fingerprint', async () => {
    const sent = captureCreatedIssues();
    const url = 'https://scc.example/call/555-987-6543';
    await createAutoReportedIssue({
      ...withFreshDedup(),
      payload: { ...chunkFailure, url },
    });
    await createUserReportedIssue({
      ...auth,
      payload: {
        timestamp: chunkFailure.timestamp,
        url,
      },
    });
    for (const { title, body } of sent) {
      expectNoSensitiveValues(`${title}\n${body}`);
      expect(body).toContain('- URL: `https://app.invalid/[unknown-route]`');
    }
    expect(
      buildSanitizedTelemetryFingerprint(
        sanitizeErrorTelemetry(
          { ...chunkFailure, url },
          { knownAssets: KNOWN_TEST_ASSETS },
        ),
      ),
    ).not.toContain('555');
  });

  test('a path the browser chose reaches no title, body or fingerprint, through both passes', async () => {
    const sent = captureCreatedIssues();
    const urls = [
      SENSITIVE_INJECTION_URL,
      SENSITIVE_UNKNOWN_URL,
      SENSITIVE_DYNAMIC_URL,
    ];
    for (const url of urls) {
      const stackTrace = `TypeError: x\n    at render (${url}.js:1:2)`;
      const fromBrowser = sanitizeErrorTelemetry(
        {
          ...chunkFailure,
          url,
          stackTrace,
        },
        { knownAssets: KNOWN_TEST_ASSETS },
      );
      expect(
        sanitizeErrorTelemetry(fromBrowser, { knownAssets: KNOWN_TEST_ASSETS }),
      ).toEqual(fromBrowser);
      expectNoSensitiveValues(buildSanitizedTelemetryFingerprint(fromBrowser));
      await createAutoReportedIssue({
        ...withFreshDedup(),
        payload: fromBrowser,
      });
      await createUserReportedIssue({
        ...auth,
        payload: sanitizeUserIssueReport({
          timestamp: chunkFailure.timestamp,
          url,
        }),
      });
    }
    expect(sent).toHaveLength(urls.length * 2);
    for (const { title, body } of sent) {
      expectNoSensitiveValues(`${title}\n${body}`);
      expect(body).not.toContain('github');
      expect(body).toContain('- URL: `https://app.invalid/[unknown-route]`');
    }
    expect(sent[0]?.title).toBe(
      'Auto-reported error: TypeError at /[unknown-route]',
    );
    expect(sent[0]?.body).toContain(
      `    at <anonymous> (${REDACTED_FILE}:1:2)`,
    );
  });

  test('a dev URL with an IP host reaches GitHub with the placeholder origin', async () => {
    const sent = captureCreatedIssues();
    await createUserReportedIssue({
      ...auth,
      payload: {
        timestamp: chunkFailure.timestamp,
        url: 'http://127.0.0.1:5173/info',
      },
    });
    expect(sent[0]?.body).toEndWith('\n- URL: `https://app.invalid/info`');
  });

  test('an over-long stack is cut at a frame boundary with a marker', async () => {
    const sent = captureCreatedIssues();
    const frame = '    at frame (https://scc.example/assets/a-abcdef12.js:1:2)';
    await createAutoReportedIssue({
      ...withFreshDedup(),
      payload: {
        ...telemetry,
        message: 'word '.repeat(10_000),
        stackTrace: `Error: Broken\n${`${frame}\n`.repeat(5_000)}`,
      },
    });
    const body = sent[0]?.body ?? '';
    expect(body).toContain(
      `    at <anonymous> (https://app.invalid/assets/a-abcdef12.js:1:2)\n${TRUNCATED}\n`,
    );
    expect(body).toContain('- Message: `[message omitted: 9999 characters]`');
    expect(body.length).toBeLessThan(GITHUB_ISSUE_BODY_MAX);
  });
});

describe('createAutoReportedIssue', () => {
  test('pins the fallback GitHub issue scan cap to one page', () => {
    expect(GITHUB_FALLBACK_MAX_PAGES).toBe(1);
  });

  test('seeds the durable index from a page-1 open issue match and serves subsequent reports without GitHub calls', async () => {
    const dedup = createMemoryErrorDedup();
    const fetchMock = githubWith([
      {
        number: 11,
        body: await filedBody(chunkFailureNextBuild),
        pull_request: {},
      },
      { number: 24, body: await filedBody(chunkFailureNextBuild) },
    ]);

    expect(
      await createAutoReportedIssue({ ...auth, dedup, payload: chunkFailure }),
    ).toEqual({ deduped: true, issueNumber: 24 });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const requestedUrl = new URL(requestUrl(fetchMock.mock.calls[0]?.[0]));
    expect(requestedUrl.searchParams.get('state')).toBe('open');
    expect(requestedUrl.searchParams.get('labels')).toBe('auto-reported');
    expect(requestedUrl.searchParams.get('sort')).toBe('created');
    expect(requestedUrl.searchParams.get('direction')).toBe('desc');
    expect(requestedUrl.searchParams.get('per_page')).toBe('100');
    expect(requestedUrl.searchParams.get('page')).toBe('1');

    expect(
      await createAutoReportedIssue({
        ...auth,
        dedup,
        payload: chunkFailureNextBuild,
      }),
    ).toEqual({ deduped: true, issueNumber: 24 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('bounds fallback GitHub lookup to page 1 regardless of total open issue count', async () => {
    const dedup = createMemoryErrorDedup();
    const fetchMock = githubWith(
      Array.from({ length: 100 }, (_, index) => ({
        number: index + 1,
        body: '- Fingerprint: different',
      })),
      [{ number: 151, body: await filedBody(chunkFailureNextBuild) }],
    );

    expect(
      await createAutoReportedIssue({ ...auth, dedup, payload: chunkFailure }),
    ).toEqual({ id: 2, number: 201 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(
      fetchMock.mock.calls.map(([input, init]) => [
        init?.method ?? 'GET',
        new URL(requestUrl(input)).pathname,
        new URL(requestUrl(input)).searchParams.get('page'),
      ]),
    ).toEqual([
      ['GET', '/repos/acme/scc/issues', '1'],
      ['POST', '/repos/acme/scc/issues', null],
    ]);

    expect(
      await createAutoReportedIssue({
        ...auth,
        dedup,
        payload: chunkFailureNextBuild,
      }),
    ).toEqual({ deduped: true, issueNumber: 201 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('concurrent reports with the same normalized fingerprint create at most one issue', async () => {
    const dedup = createMemoryErrorDedup();
    const releasePost = Promise.withResolvers<void>();
    const postStarted = Promise.withResolvers<void>();
    let posts = 0;
    const fetchMock = mock(async (input: RequestInfo | URL) => {
      if (requestUrl(input).includes('/issues?')) return Response.json([]);
      posts += 1;
      postStarted.resolve();
      await releasePost.promise;
      return Response.json({ id: 2, number: 55 }, { status: 201 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const first = createAutoReportedIssue({
      ...auth,
      dedup,
      payload: chunkFailure,
    });
    await postStarted.promise;

    const second = createAutoReportedIssue({
      ...auth,
      dedup,
      payload: chunkFailureNextBuild,
    });
    const third = createAutoReportedIssue({
      ...auth,
      dedup,
      payload: { ...chunkFailure, message: 'Different user-specific detail' },
    });

    expect(await second).toEqual({ deduped: true, issueNumber: undefined });
    expect(await third).toEqual({ deduped: true, issueNumber: undefined });

    releasePost.resolve();
    expect(await first).toEqual({ id: 2, number: 55 });
    expect(posts).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    expect(
      await createAutoReportedIssue({ ...auth, dedup, payload: chunkFailure }),
    ).toEqual({ deduped: true, issueNumber: 55 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('rechecks an indexed issue after one hour and files a new issue when it is closed or deleted', async () => {
    let now = 1_000_000;
    const dedup = createMemoryErrorDedup(() => now);
    const issueStates = new Map<number, 'open' | 'closed' | 404>();
    let nextNumber = 40;
    const calls: string[] = [];

    globalThis.fetch = mock(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(requestUrl(input));
        const method = init?.method ?? 'GET';
        calls.push(`${method} ${url.pathname}${url.search ? '?list' : ''}`);
        if (url.search) return Response.json([]);
        if (method === 'POST') {
          nextNumber += 1;
          issueStates.set(nextNumber, 'open');
          return Response.json(
            { id: nextNumber, number: nextNumber },
            { status: 201 },
          );
        }
        const issueNumber = Number(url.pathname.split('/').pop());
        const state = issueStates.get(issueNumber);
        if (state === 404) return new Response('not found', { status: 404 });
        return Response.json({ number: issueNumber, state });
      },
    ) as unknown as typeof fetch;

    expect(
      await createAutoReportedIssue({ ...auth, dedup, payload: chunkFailure }),
    ).toEqual({ id: 41, number: 41 });

    now += 3_599_999;
    expect(
      await createAutoReportedIssue({ ...auth, dedup, payload: chunkFailure }),
    ).toEqual({ deduped: true, issueNumber: 41 });
    expect(calls).toEqual([
      'GET /repos/acme/scc/issues?list',
      'POST /repos/acme/scc/issues',
    ]);

    now += 1;
    expect(
      await createAutoReportedIssue({ ...auth, dedup, payload: chunkFailure }),
    ).toEqual({ deduped: true, issueNumber: 41 });
    expect(calls).toEqual([
      'GET /repos/acme/scc/issues?list',
      'POST /repos/acme/scc/issues',
      'GET /repos/acme/scc/issues/41',
    ]);

    issueStates.set(41, 'closed');
    now += 3_600_000;
    expect(
      await createAutoReportedIssue({ ...auth, dedup, payload: chunkFailure }),
    ).toEqual({ id: 42, number: 42 });
    expect(calls.slice(3)).toEqual([
      'GET /repos/acme/scc/issues/41',
      'POST /repos/acme/scc/issues',
    ]);

    now += 1_000;
    expect(
      await createAutoReportedIssue({ ...auth, dedup, payload: chunkFailure }),
    ).toEqual({ deduped: true, issueNumber: 42 });
    expect(calls).toHaveLength(5);

    issueStates.set(42, 404);
    now += 3_600_000;
    expect(
      await createAutoReportedIssue({ ...auth, dedup, payload: chunkFailure }),
    ).toEqual({ id: 43, number: 43 });
    expect(calls.slice(5)).toEqual([
      'GET /repos/acme/scc/issues/42',
      'POST /repos/acme/scc/issues',
    ]);
  });

  test('concurrent reports against a stale closed issue perform one recheck and create at most one replacement issue', async () => {
    let now = 1_000_000;
    const dedup = createMemoryErrorDedup(() => now);
    const recheckStarted = Promise.withResolvers<void>();
    const releaseRecheck = Promise.withResolvers<void>();
    let posts = 0;
    let rechecks = 0;

    globalThis.fetch = mock(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(requestUrl(input));
        const method = init?.method ?? 'GET';
        if (url.search) return Response.json([]);
        if (method === 'POST') {
          posts += 1;
          return Response.json(
            { id: 100 + posts, number: 100 + posts },
            { status: 201 },
          );
        }
        rechecks += 1;
        recheckStarted.resolve();
        await releaseRecheck.promise;
        return Response.json({ number: 101, state: 'closed' });
      },
    ) as unknown as typeof fetch;

    expect(
      await createAutoReportedIssue({ ...auth, dedup, payload: chunkFailure }),
    ).toEqual({ id: 101, number: 101 });

    now += 3_600_000;
    const first = createAutoReportedIssue({
      ...auth,
      dedup,
      payload: chunkFailure,
    });
    await recheckStarted.promise;

    const concurrent = createAutoReportedIssue({
      ...auth,
      dedup,
      payload: chunkFailureNextBuild,
    });
    expect(await concurrent).toEqual({ deduped: true, issueNumber: 101 });

    releaseRecheck.resolve();
    expect(await first).toEqual({ id: 102, number: 102 });
    expect(rechecks).toBe(1);
    expect(posts).toBe(2);
  });

  test('releases the claim on upstream HTTP, network, and timeout failures so subsequent reports recover', async () => {
    const dedup = createMemoryErrorDedup();
    let mode: 'fail-get' | 'fail-post-http' | 'fail-post-network' | 'ok' =
      'fail-get';
    globalThis.fetch = mock(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const method = init?.method ?? 'GET';
        if (requestUrl(input).includes('/issues?')) {
          if (mode === 'fail-get') return new Response('down', { status: 503 });
          return Response.json([]);
        }
        if (method === 'POST') {
          if (mode === 'fail-post-http')
            return new Response('down', { status: 503 });
          if (mode === 'fail-post-network') throw new Error('offline');
          return Response.json({ id: 9, number: 9 }, { status: 201 });
        }
        return Response.json({});
      },
    ) as unknown as typeof fetch;

    await expect(
      createAutoReportedIssue({ ...auth, dedup, payload: chunkFailure }),
    ).rejects.toMatchObject({ kind: 'http', status: 503 });

    mode = 'fail-post-http';
    await expect(
      createAutoReportedIssue({ ...auth, dedup, payload: chunkFailure }),
    ).rejects.toMatchObject({ kind: 'http', status: 503 });

    mode = 'fail-post-network';
    await expect(
      createAutoReportedIssue({ ...auth, dedup, payload: chunkFailure }),
    ).rejects.toMatchObject({ kind: 'network' });

    mode = 'ok';
    expect(
      await createAutoReportedIssue({ ...auth, dedup, payload: chunkFailure }),
    ).toEqual({ id: 9, number: 9 });
  });

  test('recovers without duplicating when a timed-out POST actually created the issue on GitHub', async () => {
    jest.useFakeTimers();
    const dedup = createMemoryErrorDedup();
    const body = await filedBody(chunkFailure);
    const hung = Promise.withResolvers<void>();
    let phase: 'timeout' | 'created-on-github' = 'timeout';
    let posts = 0;

    globalThis.fetch = mock(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        if (requestUrl(input).includes('/issues?')) {
          return Response.json(
            phase === 'created-on-github' ? [{ number: 88, body }] : [],
          );
        }
        if (init?.method === 'POST') {
          posts += 1;
          hung.resolve();
          return new Promise<Response>(() => {});
        }
        return Response.json({});
      },
    ) as unknown as typeof fetch;

    const first = createAutoReportedIssue({
      ...auth,
      dedup,
      payload: chunkFailure,
    }).catch((caught: unknown) => caught);
    await hung.promise;
    jest.advanceTimersByTime(10_000);
    expect(await first).toMatchObject({ kind: 'timeout' });

    phase = 'created-on-github';
    expect(
      await createAutoReportedIssue({ ...auth, dedup, payload: chunkFailure }),
    ).toEqual({ deduped: true, issueNumber: 88 });
    expect(posts).toBe(1);
  });

  test('preserves the tracked issue when recheck fails, and discards it when POST fails after close', async () => {
    let now = 1_000_000;
    const dedup = createMemoryErrorDedup(() => now);
    const calls: string[] = [];
    let recheckMode: 'fail' | 'closed' = 'fail';
    let postMode: 'ok' | 'fail' = 'ok';
    let nextNumber = 50;

    globalThis.fetch = mock(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(requestUrl(input));
        const method = init?.method ?? 'GET';
        calls.push(`${method} ${url.pathname}${url.search ? '?list' : ''}`);
        if (url.search) return Response.json([]);
        if (method === 'POST') {
          if (postMode === 'fail')
            return new Response('unavailable', { status: 503 });
          nextNumber += 1;
          return Response.json(
            { id: nextNumber, number: nextNumber },
            { status: 201 },
          );
        }
        if (recheckMode === 'fail')
          return new Response('unavailable', { status: 503 });
        return Response.json({ number: 51, state: 'closed' });
      },
    ) as unknown as typeof fetch;

    expect(
      await createAutoReportedIssue({ ...auth, dedup, payload: chunkFailure }),
    ).toEqual({ id: 51, number: 51 });

    now += 3_600_000;
    await expect(
      createAutoReportedIssue({ ...auth, dedup, payload: chunkFailure }),
    ).rejects.toMatchObject({ kind: 'http', status: 503 });

    recheckMode = 'closed';
    postMode = 'fail';
    await expect(
      createAutoReportedIssue({ ...auth, dedup, payload: chunkFailure }),
    ).rejects.toMatchObject({ kind: 'http', status: 503 });

    postMode = 'ok';
    expect(
      await createAutoReportedIssue({ ...auth, dedup, payload: chunkFailure }),
    ).toEqual({ id: 52, number: 52 });

    expect(calls).toEqual([
      'GET /repos/acme/scc/issues?list',
      'POST /repos/acme/scc/issues',
      'GET /repos/acme/scc/issues/51',
      'GET /repos/acme/scc/issues/51',
      'POST /repos/acme/scc/issues',
      'GET /repos/acme/scc/issues?list',
      'POST /repos/acme/scc/issues',
    ]);
  });

  test('an issue filed under an earlier fingerprint gets one new issue, and no raw text is sent', async () => {
    const unsanitized = JSON.stringify({
      url: SENSITIVE_URL,
      message: SENSITIVE_MESSAGE,
      stackTrace: '',
    });
    const fetchMock = githubWith([
      { number: 5, body: `- Fingerprint: ${unsanitized}` },
    ]);
    const payload = {
      ...chunkFailure,
      url: SENSITIVE_URL,
      message: SENSITIVE_MESSAGE,
    };

    expect(
      await createAutoReportedIssue({ ...withFreshDedup(), payload }),
    ).toEqual({
      id: 2,
      number: 201,
    });
    for (const [input, init] of fetchMock.mock.calls as unknown as [
      string,
      RequestInit | undefined,
    ][])
      expectNoSensitiveValues(`${input}\n${requestBodyText(init?.body)}`);
  });

  test('reports that differ only below the top five frames are deduped together', async () => {
    const frames =
      '    at frame (https://example.com/assets/a.js:1:2)\n'.repeat(5);
    const first = {
      ...chunkFailure,
      stackTrace: `TypeError: x\n${frames}    at first (x.js:1:2)`,
    };
    const second = {
      ...chunkFailure,
      stackTrace: `TypeError: y\n${frames}    at second (x.js:1:2)`,
    };
    expect(
      await issueFingerprint(
        sanitizeErrorTelemetry(first, { knownAssets: KNOWN_TEST_ASSETS }),
      ),
    ).toBe(
      await issueFingerprint(
        sanitizeErrorTelemetry(second, { knownAssets: KNOWN_TEST_ASSETS }),
      ),
    );
    const fetchMock = githubWith([{ number: 9, body: await filedBody(first) }]);
    expect(
      await createAutoReportedIssue({ ...withFreshDedup(), payload: second }),
    ).toEqual({ deduped: true, issueNumber: 9 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("reports that differ in a top frame's file are not deduped together", async () => {
    const first = {
      ...chunkFailure,
      stackTrace:
        'TypeError: x\n    at first (https://example.com/assets/a-abcdef12.js:1:2)',
    };
    const second = {
      ...chunkFailure,
      stackTrace:
        'TypeError: x\n    at second (https://example.com/assets/main-abcdef12.js:1:2)',
    };
    const fetchMock = githubWith([{ number: 9, body: await filedBody(first) }]);
    expect(
      await createAutoReportedIssue({ ...withFreshDedup(), payload: second }),
    ).toEqual({ id: 2, number: 201 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('GitHub issue body size', () => {
  const worstCase = {
    timestamp: '2026-04-27T12:00:00.000Z',
    url: '\u0001'.repeat(2_048),
    message: '\u0001'.repeat(1_000),
    stackTrace: '\u0001'.repeat(16_000),
  };

  test('a worst-case escaped auto-reported issue body stays under the GitHub limit and still dedupes', async () => {
    const body = await filedBody(worstCase);
    expect(GITHUB_ISSUE_BODY_MAX).toBe(65_536);
    expect(body.length).toBeLessThanOrEqual(GITHUB_ISSUE_BODY_MAX);
    expect(body).not.toContain('\u0001');

    githubWith([{ number: 7, body }]);
    expect(
      await createAutoReportedIssue({
        ...withFreshDedup(),
        payload: worstCase,
      }),
    ).toEqual({ deduped: true, issueNumber: 7 });
  });

  test('every issue body sent to GitHub stays under its limit', async () => {
    const sent = captureCreatedIssues();
    await createAutoReportedIssue({ ...withFreshDedup(), payload: worstCase });
    await createUserReportedIssue({
      ...auth,
      payload: {
        timestamp: worstCase.timestamp,
        url: `https://example.com/${'a'.repeat(2_000)}`,
      },
    });
    expect(sent).toHaveLength(2);
    for (const { body } of sent)
      expect(body.length).toBeLessThanOrEqual(GITHUB_ISSUE_BODY_MAX);
  });

  test('fields of backticks at their limits reach GitHub only as placeholders', async () => {
    const backticks = (count: number) => '`'.repeat(count);
    const sent = captureCreatedIssues();
    await createAutoReportedIssue({
      ...withFreshDedup(),
      payload: {
        timestamp: worstCase.timestamp,
        url: 'https://example.com/',
        message: backticks(REPORT_FIELD_LIMITS.message),
        stackTrace: backticks(REPORT_FIELD_LIMITS.stackTrace),
      },
    });
    const body = sent[0]?.body ?? '';
    expect(body).toContain('- Message: `[message omitted: 1000 characters]`');
    expect(body.endsWith('\n```\nError\n```')).toBe(true);
    expect(body).not.toContain('````');
  });

  test('a user report whose URL is not http(s) reaches GitHub with the placeholder origin', async () => {
    const sent = captureCreatedIssues();
    await createUserReportedIssue({
      ...auth,
      payload: {
        timestamp: worstCase.timestamp,
        url: `a:${'`'.repeat(REPORT_FIELD_LIMITS.url - 2)}`,
      },
    });
    expect(sent[0]?.body).toEndWith(
      '\n- URL: `https://app.invalid/[unknown-route]`',
    );
  });
});

describe('GitHub error responses', () => {
  test('keep only the status: the error body is free text, never read', async () => {
    let cancelled = false;
    const body = new ReadableStream({
      pull(controller) {
        controller.enqueue(
          new TextEncoder().encode('Bad credentials for jane.doe@example.com'),
        );
      },
      cancel() {
        cancelled = true;
      },
    });
    globalThis.fetch = mock(
      async () => new Response(body, { status: 422 }),
    ) as unknown as typeof fetch;
    const error = await createUserReportedIssue({
      ...auth,
      payload: {
        timestamp: '2026-04-27T12:00:00.000Z',
        url: 'https://example.com/',
      },
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GitHubIssueCreationError);
    expect(error).toMatchObject({ kind: 'http', status: 422 });
    expectNoSensitiveValues(JSON.stringify(error));
    expect(cancelled).toBe(true);
  });
});

describe('GitHub request deadline', () => {
  const telemetry = {
    timestamp: '2026-04-27T12:00:00.000Z',
    url: 'https://example.com/',
    message: 'Chunk failed',
  };

  function hangingFetch(hangOn: (init?: RequestInit) => boolean) {
    const calls: RequestInit[] = [];
    const hung = Promise.withResolvers<void>();
    globalThis.fetch = mock(async (_input: unknown, init?: RequestInit) => {
      calls[calls.length] = init ?? {};
      if (!hangOn(init)) return Response.json([]);
      hung.resolve();
      return new Promise<Response>(() => {});
    }) as unknown as typeof fetch;
    return { calls, hung: hung.promise };
  }

  test('a user-reported issue that never answers is aborted at 10s, in one attempt', async () => {
    jest.useFakeTimers();
    const github = hangingFetch(() => true);
    const result = createUserReportedIssue({
      repo: 'acme/scc',
      token: 'token-123',
      payload: { ...telemetry },
    }).catch((caught: unknown) => caught);

    await github.hung;
    jest.advanceTimersByTime(10_000);
    const error = await result;

    expect(error).toBeInstanceOf(GitHubIssueCreationError);
    expect((error as GitHubIssueCreationError).kind).toBe('timeout');
    expect(github.calls).toHaveLength(1);
    expect(github.calls[0]?.signal?.aborted).toBe(true);
  });

  test('a deduplication search that never answers times out without creating an issue', async () => {
    jest.useFakeTimers();
    const github = hangingFetch((init) => init?.method === 'GET');
    const result = createAutoReportedIssue({
      repo: 'acme/scc',
      token: 'token-123',
      dedup: createMemoryErrorDedup(),
      payload: telemetry,
    }).catch((caught: unknown) => caught);

    await github.hung;
    jest.advanceTimersByTime(10_000);

    expect(await result).toMatchObject({ kind: 'timeout' });
    expect(github.calls.map((init) => init.method)).toEqual(['GET']);
  });

  test('an auto-reported issue creation that times out is attempted once', async () => {
    jest.useFakeTimers();
    const github = hangingFetch((init) => init?.method === 'POST');
    const result = createAutoReportedIssue({
      repo: 'acme/scc',
      token: 'token-123',
      dedup: createMemoryErrorDedup(),
      payload: telemetry,
    }).catch((caught: unknown) => caught);

    await github.hung;
    jest.advanceTimersByTime(10_000);

    expect(await result).toMatchObject({ kind: 'timeout' });
    expect(github.calls.map((init) => init.method)).toEqual(['GET', 'POST']);
  });
});
