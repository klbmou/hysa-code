import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createTranscribeHandler,
  type SttProvider,
  type TranscribeDependencies,
} from '../src/web/controllers/transcribe.controller.js';

const GROQ: SttProvider = {
  name: 'groq',
  apiKey: 'gsk-test-key',
  baseUrl: 'https://api.groq.com/openai/v1',
  model: 'whisper-large-v3',
};

const TINY_AUDIO = Buffer.from('fake-audio-bytes').toString('base64');

function makeDeps(overrides: Partial<TranscribeDependencies> = {}): TranscribeDependencies {
  return {
    fetchImpl: async () =>
      new Response(JSON.stringify({ text: 'مرحبًا نغم' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    resolveSttProvider: () => GROQ,
    ...overrides,
  };
}

describe('POST /api/transcribe handler', () => {
  it('returns 501 with no_stt_provider when neither Groq nor OpenAI is configured', async () => {
    const handler = createTranscribeHandler(makeDeps({ resolveSttProvider: () => null }));
    const result = await handler({ audio: TINY_AUDIO, mimeType: 'audio/m4a' });
    assert.equal(result.status, 501);
    assert.equal(result.body.ok, false);
    assert.equal(result.body.code, 'no_stt_provider');
  });

  it('returns 400 when audio payload is missing', async () => {
    const handler = createTranscribeHandler(makeDeps());
    const result = await handler({ mimeType: 'audio/m4a' });
    assert.equal(result.status, 400);
    assert.equal(result.body.code, 'invalid_request');
  });

  it('returns 400 when audio payload is not valid base64', async () => {
    const handler = createTranscribeHandler(makeDeps());
    const result = await handler({ audio: 'not base64 !!!', mimeType: 'audio/m4a' });
    assert.equal(result.status, 400);
    assert.equal(result.body.code, 'invalid_request');
  });

  it('returns 400 when mimeType is not audio/*', async () => {
    const handler = createTranscribeHandler(makeDeps());
    const result = await handler({ audio: TINY_AUDIO, mimeType: 'text/plain' });
    assert.equal(result.status, 400);
    assert.equal(result.body.code, 'invalid_request');
  });

  it('returns 413 when the audio exceeds the configured limit', async () => {
    const handler = createTranscribeHandler(makeDeps({ maxAudioBytes: 8 }));
    const result = await handler({ audio: TINY_AUDIO, mimeType: 'audio/m4a' });
    assert.equal(result.status, 413);
    assert.equal(result.body.code, 'audio_too_large');
  });

  it('uploads multipart audio to the Groq whisper endpoint and returns the transcript', async () => {
    let captured: { url: string; init: RequestInit } | null = null;
    const handler = createTranscribeHandler(
      makeDeps({
        fetchImpl: (async (input: unknown, init?: unknown) => {
          captured = { url: String(input), init: (init ?? {}) as RequestInit };
          return new Response(JSON.stringify({ text: 'جاهز للعمل' }), { status: 200 });
        }) as typeof fetch,
      }),
    );

    const result = await handler({ audio: TINY_AUDIO, mimeType: 'audio/m4a', language: 'ar' });

    assert.ok(captured, 'expected a fetch call');
    assert.equal(captured!.url, 'https://api.groq.com/openai/v1/audio/transcriptions');
    assert.equal(
      (captured!.init.headers as Record<string, string>).Authorization,
      'Bearer gsk-test-key',
    );
    const form = captured!.init.body as FormData;
    assert.ok(form instanceof FormData, 'expected a FormData body');
    assert.equal(form.get('model'), 'whisper-large-v3');
    assert.equal(form.get('response_format'), 'json');
    assert.equal(form.get('language'), 'ar');
    const file = form.get('file');
    assert.ok(file instanceof Blob, 'expected a Blob file part');
    assert.equal((file as Blob).type, 'audio/m4a');
    assert.equal((file as Blob).size, Buffer.from(TINY_AUDIO, 'base64').length);

    assert.equal(result.status, 200);
    assert.equal(result.body.ok, true);
    assert.equal(result.body.text, 'جاهز للعمل');
    assert.equal(result.body.provider, 'groq');
    assert.equal(result.body.model, 'whisper-large-v3');
  });

  it('accepts a data URL audio payload', async () => {
    const handler = createTranscribeHandler(makeDeps());
    const result = await handler({
      audio: `data:audio/m4a;base64,${TINY_AUDIO}`,
      mimeType: 'audio/m4a',
    });
    assert.equal(result.status, 200);
    assert.equal(result.body.text, 'مرحبًا نغم');
  });

  it('ignores an invalid language value instead of failing', async () => {
    let captured: RequestInit | null = null;
    const handler = createTranscribeHandler(
      makeDeps({
        fetchImpl: (async (_input: unknown, init?: unknown) => {
          captured = (init ?? {}) as RequestInit;
          return new Response(JSON.stringify({ text: 'ok' }), { status: 200 });
        }) as typeof fetch,
      }),
    );
    const result = await handler({ audio: TINY_AUDIO, mimeType: 'audio/m4a', language: 'xx-bad!' });
    assert.equal(result.status, 200);
    const form = captured!.body as FormData;
    assert.equal(form.get('language'), null);
  });

  it('maps provider HTTP errors to 502 transcription_failed', async () => {
    const handler = createTranscribeHandler(
      makeDeps({
        fetchImpl: (async () =>
          new Response(JSON.stringify({ error: { message: 'rate limited' } }), {
            status: 429,
          })) as typeof fetch,
      }),
    );
    const result = await handler({ audio: TINY_AUDIO, mimeType: 'audio/m4a' });
    assert.equal(result.status, 502);
    assert.equal(result.body.code, 'transcription_failed');
    assert.ok(String(result.body.error).includes('429'));
  });

  it('returns 502 when the provider returns an empty transcript', async () => {
    const handler = createTranscribeHandler(
      makeDeps({
        fetchImpl: (async () => new Response(JSON.stringify({ text: '   ' }), { status: 200 })) as typeof fetch,
      }),
    );
    const result = await handler({ audio: TINY_AUDIO, mimeType: 'audio/m4a' });
    assert.equal(result.status, 502);
    assert.equal(result.body.code, 'transcription_failed');
  });
});
