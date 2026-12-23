import { MockLanguageModelV4 } from 'ai/test';

export function promptOf(call: MockLanguageModelV4['doGenerateCalls'][number]) {
  const textOf = (role: string) =>
    call.prompt
      .filter((message) => message.role === role)
      .flatMap(({ content }) =>
        typeof content === 'string'
          ? [content]
          : content.map((part) => (part.type === 'text' ? part.text : '')),
      )
      .join('\n');
  return { user: textOf('user'), system: textOf('system') };
}

export function createMockJsonModel(output: unknown) {
  return new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [
        {
          type: 'text',
          text: JSON.stringify(output),
        },
      ],
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: {
        inputTokens: {
          total: 10,
          noCache: 10,
          cacheRead: undefined,
          cacheWrite: undefined,
        },
        outputTokens: {
          total: 20,
          text: 20,
          reasoning: undefined,
        },
      },
      warnings: [],
    }),
  });
}
