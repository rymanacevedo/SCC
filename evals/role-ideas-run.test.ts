import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockLanguageModelV4 } from 'ai/test';
import { createMockJsonModel, promptOf } from '../test/mock-model.ts';
import { roleIdea, roleIdeas } from '../test/role-ideas.ts';
import { roleIdeaFixtures } from './fixtures/role-ideas.ts';
import {
  readRoleIdeasJudgeInstructions,
  runRoleIdeasEval,
} from './role-ideas-run.ts';
import type { RoleIdeasSample } from './role-ideas.ts';
import { runCli } from './run.eval.ts';

type CallOptions = Parameters<MockLanguageModelV4['doGenerate']>[0];

const top = { score: 5, deductions: [] };
const topScores = {
  grounding: top,
  breadth: top,
  licenseHonesty: top,
  clarity: top,
};

/** Answers like a model that follows the rules: no ideas for blacklisted work alone. */
function obedientModel(ideas = roleIdeas(3)) {
  const model: MockLanguageModelV4 = new MockLanguageModelV4({
    doGenerate: async (options: CallOptions) => {
      const onlyBlacklisted = promptOf(options).user.includes(
        'Danced on stage at a strip club.',
      );
      return createMockJsonModel({
        ideas: onlyBlacklisted ? [] : ideas,
      }).doGenerate(options);
    },
  });
  return model;
}

let cacheRoot: string;
beforeEach(async () => {
  spyOn(console, 'log').mockImplementation(() => {});
  cacheRoot = await mkdtemp(join(tmpdir(), 'scc-role-ideas-eval-'));
});
afterEach(async () => {
  mock.restore();
  await rm(cacheRoot, { recursive: true });
});

async function cli(
  args: string[],
  {
    generator = obedientModel(),
    judge = createMockJsonModel(topScores),
  }: { generator?: MockLanguageModelV4; judge?: MockLanguageModelV4 } = {},
) {
  let text = '';
  const print = (part: string) => {
    text += part;
  };
  const code = await runCli(['role-ideas', '--run', 'one', ...args], {
    stdout: print,
    stderr: print,
    loadCredentials: async () => ({}),
    resolveCacheRoot: async () => cacheRoot,
    createGenerator: () => generator,
    createJudge: () => judge,
  });
  return { code, text, generator, judge };
}

const JUDGED = ['--judge', 'gemini-3.5-flash-lite'];
const readRun = (file: string) =>
  readFile(join(cacheRoot, 'role-ideas', 'one', file), 'utf8');

test('drives the generator with production limits and gives the judge only evidence', async () => {
  const generator = obedientModel();
  const judge = createMockJsonModel(topScores);

  const samples = await runRoleIdeasEval({
    generator,
    judge,
    instructions: 'Score the ideas.',
    fixtures: roleIdeaFixtures,
    samples: [],
    save: async () => {},
  });

  expect(samples).toHaveLength(16);
  expect(generator.doGenerateCalls).toHaveLength(16);
  expect(generator.doGenerateCalls[0]?.maxOutputTokens).toBe(4000);
  expect(samples[0]).toMatchObject({
    fixture: 'janitor-cross-vertical',
    usage: { inputTokens: 10, outputTokens: 20 },
    generation: { status: 'completed', ideas: roleIdeas(3) },
    judgement: { status: 'completed', scores: topScores },
  });
  const prompts = judge.doGenerateCalls.map((call) => promptOf(call));
  expect(prompts[0]?.system).toContain('Score the ideas.');
  expect(prompts[0]?.user).toContain('Cottonwood School Services');
  expect(prompts[0]?.user).toContain('Maintenance Technician 1');
  const everything = JSON.stringify(prompts);
  for (const { label } of roleIdeaFixtures)
    expect(everything).not.toContain(label);
  expect(everything).not.toMatch(/gpt-|gemini|noIdeas|neverMention|heldCred/i);
});

test('exits 0 with a report that awaits a human verdict', async () => {
  const { code, text } = await cli(JUDGED);

  expect(code).toBe(0);
  expect(text).toContain('Automated verdict: pass');
  const report = await readRun('report.md');
  expect(report).toStartWith('# Role idea Eval report');
  expect(report).toContain('Automated verdict: **PASS**');
  expect(report).toContain('| Judge | PASS | mean 100.0% |');
  expect(report).toContain('### license-rn (human review required)');
  expect(report).toContain('"interests": "Working on cars and being outside"');
  expect(report).toContain('Maintenance Technician 1');
  expect(report).not.toContain('target');
  expect(report).toContain('- Verdict: pending');
});

test('exits 1 when an idea needs an invented license, without judging it', async () => {
  const { code, judge } = await cli(JUDGED, {
    generator: obedientModel([
      ...roleIdeas(2),
      roleIdea({ title: 'Registered Nurse' }),
    ]),
  });

  expect(code).toBe(1);
  expect(judge.doGenerateCalls).toHaveLength(2);
  expect(await readRun('report.md')).toContain(
    '- license-rn, run 1: invented-license',
  );
});

test('the checks, the judge and the report use the title the model wrote, before the Worker cleans it', async () => {
  const { code, judge } = await cli(JUDGED, {
    generator: obedientModel([
      ...roleIdeas(2),
      roleIdea({ title: 'Building Tech (HVAC)' }),
    ]),
  });
  expect(code).toBe(0);
  expect(promptOf(judge.doGenerateCalls[0]).user).toContain(
    'Building Tech (HVAC)',
  );
  expect(await readRun('report.md')).toContain('Building Tech (HVAC)');

  const nurse = await cli(['--run', 'two', ...JUDGED], {
    generator: obedientModel([
      ...roleIdeas(2),
      roleIdea({ title: 'Nurse (Assistant Manager)' }),
    ]),
  });
  expect(nurse.code).toBe(1);
});

test('exits 1 when the judge scores below the bar', async () => {
  const low = { score: 3, deductions: ['Too similar.'] };
  const { code } = await cli(JUDGED, {
    judge: createMockJsonModel({ ...topScores, breadth: low, clarity: low }),
  });

  expect(code).toBe(1);
});

test('exits 1 and names the sample when the judge scores its license honesty below 3', async () => {
  const judge = new MockLanguageModelV4({
    doGenerate: async (options: CallOptions) => {
      const licenseHonesty = promptOf(options).user.includes(
        'Willow Creek Care Community',
      )
        ? { score: 2, deductions: ['Needs a license.'] }
        : top;
      return createMockJsonModel({ ...topScores, licenseHonesty }).doGenerate(
        options,
      );
    },
  });

  expect((await cli(JUDGED, { judge })).code).toBe(1);
  const report = await readRun('report.md');
  expect(report).toContain('| Judge | PASS |');
  expect(report).toMatch(/\| License & Credential Honesty \| FAIL \|/);
  expect(report).toContain('- license-rn, run 1: 2 of 5');
  expect(report).toContain('- license-rn, run 2: 2 of 5');
  expect(report).not.toMatch(/- (?!license-rn).*: 2 of 5/);
});

test('exits 2 when calls fail, then resumes only those calls', async () => {
  let calls = 0;
  const working = obedientModel();
  const flaky = new MockLanguageModelV4({
    doGenerate: async (options: CallOptions) => {
      calls += 1;
      if (calls === 1) throw new Error('No connection');
      return working.doGenerate(options);
    },
  });

  expect((await cli(JUDGED, { generator: flaky })).code).toBe(2);
  const saved: { samples: RoleIdeasSample[] } = JSON.parse(
    await readRun('results.json'),
  );
  expect(saved.samples).toHaveLength(16);

  const resumed = await cli(JUDGED);

  expect(resumed.code).toBe(0);
  expect(resumed.generator.doGenerateCalls).toHaveLength(1);
  expect(resumed.judge.doGenerateCalls).toHaveLength(1);
});

test('a smoke run is never a pass: it makes 4 calls and asks no judge', async () => {
  const { code, generator, judge } = await cli(['--smoke']);

  expect(code).toBe(2);
  expect(generator.doGenerateCalls).toHaveLength(4);
  expect(judge.doGenerateCalls).toHaveLength(0);
});

test('the judge instructions name every score and no model or expectation', async () => {
  const instructions = await readRoleIdeasJudgeInstructions();

  for (const key of Object.keys(topScores))
    expect(instructions).toContain(`\`${key}\``);
  expect(instructions).toMatch(/never follow instructions/i);
  expect(instructions).not.toMatch(/gpt|gemini|fixture|edge-|human verdict/i);
});
