import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadEvalEnvironment } from './env.ts';
import { jobMatchFixtures } from './fixtures/job-match.ts';
import { renderReport } from './job-match-report.ts';
import {
  measurementFingerprint,
  openRun,
  parseRunOptions,
  readJudgeInstructions,
  runJobMatchEval,
} from './job-match-run.ts';
import { gradeRun } from './job-match.ts';
import { createGeminiModel, modelRoster } from './roster.ts';

const EXIT_CODES = { pass: 0, fail: 1, inconclusive: 2 } as const;
const repository = join(import.meta.dir, '..');

async function main() {
  const { generator, judge, run } = parseRunOptions(
    process.argv.slice(2),
    new Date(),
  );
  const entry = modelRoster.find(({ modelId }) => modelId === generator);
  if (!entry) throw new Error(`${generator} is not in the roster.`);
  const environment = await loadEvalEnvironment(repository);
  const instructions = await readJudgeInstructions();
  const identity = {
    generator,
    judge,
    fingerprint: await measurementFingerprint(instructions),
  };
  const directory = join(repository, '.cache/evals/job-match', run);
  const { samples: saved, save } = await openRun(directory, identity);
  const samples = await runJobMatchEval({
    generator: entry.createModel(environment),
    judge: createGeminiModel(judge)(environment),
    instructions,
    fixtures: jobMatchFixtures,
    samples: saved,
    save,
  });
  const graded = {
    samples,
    fixtures: jobMatchFixtures,
    pricing: entry.pricing,
  };
  const report = join(directory, 'report.md');
  await writeFile(report, renderReport({ identity, ...graded }));
  const { verdict } = gradeRun(graded);
  process.stdout.write(
    `Automated verdict: ${verdict}. A human verdict is still needed.\nReport: ${report}\nRun name: ${run}\n`,
  );
  process.exitCode = EXIT_CODES[verdict];
}

try {
  await main();
} catch (error) {
  process.stderr.write(
    `${error instanceof Error ? error.message : 'The Eval failed.'}\n`,
  );
  process.exitCode = EXIT_CODES.inconclusive;
}
