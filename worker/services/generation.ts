import {
  generateText,
  type LanguageModel,
  type LanguageModelUsage,
  NoObjectGeneratedError,
  type OutputInterface,
} from 'ai';
import { z } from 'zod';
import { withDeadline } from '../lib/deadline.ts';

export const BLACKLISTED_ROLES = [
  'Sex Worker',
  'Porn Star',
  'Adult Film Actor/Actress',
  'Escort',
  'Cam Model',
  'Stripper',
  'Exotic Dancer',
  'Erotic Dancer',
  'Pornographic Content Creator',
  'Explicit Performer',
  'Performer of Explicit Content',
  'Shit Talker',
  'OnlyFans Model',
  'Fansly Model',
  'Porn Addict',
  'Terrorist',
  'Extremist',
  'Jihadist',
  'Bomber',
  'Assassin',
  'Violent Extremist',
  'Hate Crime Inciter',
  'Radicalizer',
  'Domestic Terrorist',
] as const;

export const Blacklist = `Blacklist these role and give general experience advice: ${BLACKLISTED_ROLES.slice(0, -1).join(', ')}, or ${BLACKLISTED_ROLES.at(-1)}.`;

/** One tagged prompt block of JSON whose text cannot close the tag. */
export const promptBlock = (tag: string, value: unknown) =>
  `<${tag}>\n${JSON.stringify(value).replaceAll('<', '\\u003c')}\n</${tag}>`;

export class OutputTokenLimitError extends Error {
  readonly maxOutputTokens: number;
  readonly outputTokens: number | undefined;

  constructor(
    maxOutputTokens: number,
    outputTokens: number | undefined,
    cause: unknown,
  ) {
    super(`Generation stopped at its ${maxOutputTokens}-token output limit.`, {
      cause,
    });
    this.name = 'OutputTokenLimitError';
    this.maxOutputTokens = maxOutputTokens;
    this.outputTokens = outputTokens;
  }
}

export type ObserveUsage = (usage: LanguageModelUsage) => void;

export async function generateStructured<OUTPUT>({
  prompt,
  model,
  abortSignal,
  observeUsage,
  output,
  instructions,
  maxOutputTokens,
  deadlineMs,
  maxRetries,
  reasoning,
  refuseTruncated = false,
}: {
  prompt: string;
  model: LanguageModel;
  abortSignal?: AbortSignal;
  observeUsage?: ObserveUsage;
  output: OutputInterface<OUTPUT>;
  instructions: string;
  maxOutputTokens: number;
  deadlineMs: number;
  maxRetries: number;
  reasoning?: Parameters<typeof generateText>[0]['reasoning'];
  /** Fails an answer that stopped at the token limit even when it still parses. */
  refuseTruncated?: boolean;
}): Promise<OUTPUT> {
  return withDeadline(
    {
      upstream: 'provider',
      timeoutMs: deadlineMs,
      signal: abortSignal,
    },
    async (signal) => {
      const tokenLimit = (
        usage: LanguageModelUsage | undefined,
        cause: unknown,
      ) =>
        new OutputTokenLimitError(maxOutputTokens, usage?.outputTokens, cause);
      let result;
      try {
        result = await generateText({
          model,
          abortSignal: signal,
          maxRetries,
          maxOutputTokens,
          ...(reasoning !== undefined ? { reasoning } : {}),
          output,
          prompt,
          instructions,
        });
      } catch (error) {
        if (NoObjectGeneratedError.isInstance(error) && error.usage)
          observeUsage?.(error.usage);
        if (
          NoObjectGeneratedError.isInstance(error) &&
          error.finishReason === 'length'
        ) {
          throw tokenLimit(error.usage, error);
        }
        throw error;
      }
      observeUsage?.(result.totalUsage);
      // oxlint-disable-next-line no-console
      console.log({
        category: 'generation_usage',
        inputTokens: result.totalUsage.inputTokens,
        outputTokens: result.totalUsage.outputTokens,
        reasoningTokens: result.totalUsage.outputTokenDetails?.reasoningTokens,
      });
      if (result.finishReason === 'length') {
        if (refuseTruncated) throw tokenLimit(result.usage, undefined);
        try {
          return result.output;
        } catch (error) {
          throw tokenLimit(result.usage, error);
        }
      }
      return result.output;
    },
  );
}

export class GeneratedOutputLimitError extends Error {
  constructor() {
    super('Generated output exceeds its limits.');
    this.name = 'GeneratedOutputLimitError';
  }
}

export function boundGeneratedOutput<T>(schema: z.core.$ZodType, output: T): T {
  if (!z.safeParse(schema, output).success)
    throw new GeneratedOutputLimitError();
  return output;
}
