import { describe, expect, it, vi } from 'vitest';
import {
  createOpenAiProvider,
  learnStyle,
  overviewSchema,
  plainExcerpt,
  queryTerms,
} from './index.ts';

describe('AI provider', () => {
  it('validates structured output, bounds completion, and meters usage', async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        choices: [{ message: { content: '{"text":"The keys are ready."}' } }],
        usage: { prompt_tokens: 100, completion_tokens: 10 },
      }),
    );
    const provider = createOpenAiProvider('test-key', transport);
    expect(
      await provider.structured(
        'gpt-4.1-mini',
        'Summarize',
        ['message'],
        overviewSchema,
      ),
    ).toEqual({
      value: { text: 'The keys are ready.' },
      usage: {
        model: 'gpt-4.1-mini',
        input: 100,
        output: 10,
        microdollars: 56,
      },
    });
    expect(transport.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
    expect(
      JSON.parse(transport.mock.calls[0]?.[1]?.body as string),
    ).toMatchObject({
      store: false,
      response_format: { type: 'json_object' },
    });
    transport.mockResolvedValueOnce(
      Response.json({
        choices: [{ message: { content: '{"text":""}' } }],
        usage: { prompt_tokens: 100, completion_tokens: 10 },
      }),
    );
    await expect(
      provider.structured(
        'gpt-4.1-mini',
        'Summarize',
        ['message'],
        overviewSchema,
      ),
    ).rejects.toThrow();
  });

  it('retries transient errors and checks the embedding dimensions', async () => {
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
      .mockResolvedValueOnce(
        Response.json({
          data: [{ embedding: Array.from({ length: 1536 }, () => 0.5) }],
          usage: { prompt_tokens: 40 },
        }),
      );
    const provider = createOpenAiProvider('test-key', transport);
    expect(
      (await provider.embed('text-embedding-3-small', 'a query')).value,
    ).toHaveLength(1536);
    expect(transport).toHaveBeenCalledTimes(2);
  });
});

describe('local mail processing', () => {
  it('uses final Sent wording to learn recurring phrasing and familiar-recipient habits', () => {
    const samples = [
      {
        text: 'Hey Sam,\n\nSounds good. Let me know if you need anything.\n\nCheers,\nAri',
        familiar: true,
      },
      {
        text: 'Hey Lee,\n\nSounds good. I will be there.\n\nCheers,\nAri',
        familiar: true,
      },
      {
        text: 'Dear team,\n\nThank you for the proposal.\n\nRegards,\nAri',
        familiar: false,
      },
      {
        text: 'Dear panel,\n\nThank you for reviewing this.\n\nRegards,\nAri',
        familiar: false,
      },
    ];
    expect(learnStyle(samples.slice(0, 1))).toBeNull();
    expect(learnStyle(samples)?.variants).toMatchObject({
      familiar: {
        greeting: 'Hey',
        signOff: 'Cheers',
        formality: 'casual',
        phrases: ['sounds good'],
      },
      other: {
        greeting: 'Dear',
        signOff: 'Regards',
        formality: 'formal',
        phrases: ['thank you'],
      },
    });
  });

  it('strips quoted history and addresses before sending excerpts, and ignores question filler', () => {
    expect(plainExcerpt('Hi alex@example.com\n> quoted mail', 100)).toBe(
      'Hi [email]',
    );
    expect(queryTerms('What did the landlord say about my deposit?')).toEqual([
      'landlord',
      'deposit',
    ]);
  });
});
