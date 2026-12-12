import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  bytesToBase64,
  base64ToBytes,
  float32ToInt16,
  resampleTo16kPCM16,
  int16ArrayToBase64,
  base64PCM16ToFloat32,
  buildSystemInstructionText,
  buildSetupMessage,
  buildAudioChunkMessage,
  buildVideoChunkMessage,
  buildDescribeTurnMessage,
  parseServerMessage,
  computeDiffRatio,
  shouldSendFrame,
  formatLatency,
} from '../logic.js';

test('bytesToBase64/base64ToBytes round-trips arbitrary bytes', () => {
  const original = new Uint8Array([0, 1, 2, 254, 255, 128, 7]);
  const encoded = bytesToBase64(original);
  const decoded = base64ToBytes(encoded);
  assert.deepEqual(Array.from(decoded), Array.from(original));
});

test('bytesToBase64 matches known base64 values', () => {
  assert.equal(bytesToBase64(new Uint8Array([0x4d, 0x61, 0x6e])), 'TWFu');
  assert.equal(bytesToBase64(new Uint8Array([0x4d])), 'TQ==');
});

test('float32ToInt16 clamps and scales correctly', () => {
  const result = float32ToInt16(new Float32Array([0, 1, -1, 2, -2, 0.5]));
  assert.deepEqual(Array.from(result), [0, 0x7fff, -0x8000, 0x7fff, -0x8000, Math.round(0.5 * 0x7fff)]);
});

test('resampleTo16kPCM16 returns input unchanged when already 16kHz', () => {
  const input = new Float32Array([0.1, 0.2, -0.3]);
  const result = resampleTo16kPCM16(input, 16000);
  assert.deepEqual(Array.from(result), Array.from(float32ToInt16(input)));
});

test('resampleTo16kPCM16 downsamples 48kHz audio to a third of the length', () => {
  const input = new Float32Array(480).fill(0.5);
  const result = resampleTo16kPCM16(input, 48000);
  assert.equal(result.length, 160);
});

test('int16ArrayToBase64 / base64PCM16ToFloat32 round-trip within rounding error', () => {
  const samples = new Float32Array([0, 0.25, -0.5, 0.75, -1, 1]);
  const int16 = float32ToInt16(samples);
  const base64 = int16ArrayToBase64(int16);
  const decoded = base64PCM16ToFloat32(base64);
  assert.equal(decoded.length, samples.length);
  for (let i = 0; i < samples.length; i++) {
    assert.ok(Math.abs(decoded[i] - samples[i]) < 0.01, `index ${i}: ${decoded[i]} vs ${samples[i]}`);
  }
});

test('buildSystemInstructionText reflects skipPrice and proactive preferences', () => {
  const withPrice = buildSystemInstructionText({ skipPrice: false, proactive: false });
  assert.match(withPrice, /価格がわかる場合は併せて伝えて/);
  assert.match(withPrice, /聞かれたときにだけ説明/);

  const noPriceProactive = buildSystemInstructionText({ skipPrice: true, proactive: true });
  assert.match(noPriceProactive, /価格は聞かれない限り伝えない/);
  assert.match(noPriceProactive, /自分から話してください/);
});

test('buildSetupMessage builds the expected nested shape, enabling transcription by default', () => {
  const msg = buildSetupMessage({ model: 'gemini-3.8-live', systemInstructionText: 'テスト指示', voiceName: 'Kore' });
  assert.deepEqual(msg, {
    setup: {
      model: 'models/gemini-3.8-live',
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } } },
      },
      systemInstruction: { parts: [{ text: 'テスト指示' }] },
      outputAudioTranscription: {},
      inputAudioTranscription: {},
    },
  });
});

test('buildSetupMessage omits transcription fields when disabled', () => {
  const msg = buildSetupMessage({
    model: 'gemini-3.8-live',
    systemInstructionText: 'x',
    enableOutputTranscription: false,
    enableInputTranscription: false,
  });
  assert.equal('outputAudioTranscription' in msg.setup, false);
  assert.equal('inputAudioTranscription' in msg.setup, false);
});

test('buildSetupMessage does not double-prefix an already-prefixed model name', () => {
  const msg = buildSetupMessage({ model: 'models/gemini-3.8-live', systemInstructionText: 'x' });
  assert.equal(msg.setup.model, 'models/gemini-3.8-live');
});

test('buildSetupMessage requires model and systemInstructionText', () => {
  assert.throws(() => buildSetupMessage({ systemInstructionText: 'x' }));
  assert.throws(() => buildSetupMessage({ model: 'gemini-3.8-live' }));
});

test('buildAudioChunkMessage / buildVideoChunkMessage shape', () => {
  assert.deepEqual(buildAudioChunkMessage('AAAA', 16000), {
    realtimeInput: { audio: { mimeType: 'audio/pcm;rate=16000', data: 'AAAA' } },
  });
  assert.deepEqual(buildVideoChunkMessage('BBBB'), {
    realtimeInput: { video: { mimeType: 'image/jpeg', data: 'BBBB' } },
  });
});

test('buildDescribeTurnMessage bundles the image and question into one ordered turn', () => {
  const msg = buildDescribeTurnMessage('BBBB', 'いま見えているものを説明してください。');
  assert.deepEqual(msg, {
    clientContent: {
      turns: [
        {
          role: 'user',
          parts: [
            { inlineData: { mimeType: 'image/jpeg', data: 'BBBB' } },
            { text: 'いま見えているものを説明してください。' },
          ],
        },
      ],
      turnComplete: true,
    },
  });
});

test('parseServerMessage handles setupComplete', () => {
  assert.deepEqual(parseServerMessage(JSON.stringify({ setupComplete: {} })), { type: 'setupComplete' });
});

test('parseServerMessage extracts audio chunks and text from serverContent', () => {
  const raw = JSON.stringify({
    serverContent: {
      modelTurn: {
        parts: [
          { inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'ZGF0YQ==' } },
          { text: 'こんにちは' },
        ],
      },
      turnComplete: true,
    },
  });
  const result = parseServerMessage(raw);
  assert.equal(result.type, 'batch');
  assert.deepEqual(result.events, [
    { type: 'audioChunk', mimeType: 'audio/pcm;rate=24000', data: 'ZGF0YQ==' },
    { type: 'text', text: 'こんにちは' },
    { type: 'turnComplete' },
  ]);
});

test('parseServerMessage extracts output and input transcription text', () => {
  const raw = JSON.stringify({
    serverContent: {
      outputTranscription: { text: 'あたたかい飲み物のボタンです。' },
      inputTranscription: { text: 'これは何ですか' },
    },
  });
  const result = parseServerMessage(raw);
  assert.equal(result.type, 'batch');
  assert.deepEqual(result.events, [
    { type: 'outputTranscription', text: 'あたたかい飲み物のボタンです。' },
    { type: 'inputTranscription', text: 'これは何ですか' },
  ]);
});

test('parseServerMessage reports interrupted', () => {
  const raw = JSON.stringify({ serverContent: { interrupted: true } });
  const result = parseServerMessage(raw);
  assert.deepEqual(result.events, [{ type: 'interrupted' }]);
});

test('parseServerMessage returns empty for content-less serverContent', () => {
  assert.deepEqual(parseServerMessage(JSON.stringify({ serverContent: {} })), { type: 'empty' });
});

test('parseServerMessage returns error on invalid JSON', () => {
  const result = parseServerMessage('not json');
  assert.equal(result.type, 'error');
});

test('parseServerMessage extracts a top-level error object', () => {
  const raw = JSON.stringify({ error: { code: 400, message: 'invalid model name', status: 'INVALID_ARGUMENT' } });
  const result = parseServerMessage(raw);
  assert.equal(result.type, 'serverError');
  assert.equal(result.message, 'invalid model name');
});

test('parseServerMessage extracts a top-level error string', () => {
  const result = parseServerMessage(JSON.stringify({ error: 'something went wrong' }));
  assert.deepEqual(result, { type: 'serverError', message: 'something went wrong', raw: 'something went wrong' });
});

test('parseServerMessage recognizes sessionResumptionUpdate', () => {
  const raw = JSON.stringify({ sessionResumptionUpdate: { newHandle: 'abc123', resumable: true } });
  const result = parseServerMessage(raw);
  assert.deepEqual(result, {
    type: 'sessionResumptionUpdate',
    sessionResumptionUpdate: { newHandle: 'abc123', resumable: true },
  });
});

test('parseServerMessage falls back to unknown for unrecognized shapes', () => {
  const result = parseServerMessage(JSON.stringify({ somethingElse: true }));
  assert.equal(result.type, 'unknown');
  assert.deepEqual(result.raw, { somethingElse: true });
});

test('computeDiffRatio returns 1 when there is nothing to compare', () => {
  assert.equal(computeDiffRatio(null, [1, 2, 3]), 1);
  assert.equal(computeDiffRatio([1, 2], [1, 2, 3]), 1);
});

test('computeDiffRatio counts the fraction of samples beyond the threshold', () => {
  const prev = [0, 0, 0, 0];
  const next = [0, 100, 0, 100];
  assert.equal(computeDiffRatio(prev, next, 24), 0.5);
});

test('shouldSendFrame always sends when forced', () => {
  assert.equal(
    shouldSendFrame({ forced: true, msSinceLastSent: 0, minIntervalMs: 2000, diffRatio: 0, changeThreshold: 0.1, watchModeEnabled: false }),
    true
  );
});

test('shouldSendFrame withholds frames before the minimum interval', () => {
  assert.equal(
    shouldSendFrame({ forced: false, msSinceLastSent: 100, minIntervalMs: 2000, diffRatio: 1, changeThreshold: 0.1, watchModeEnabled: true }),
    false
  );
});

test('shouldSendFrame withholds frames when watch mode is off', () => {
  assert.equal(
    shouldSendFrame({ forced: false, msSinceLastSent: 5000, minIntervalMs: 2000, diffRatio: 1, changeThreshold: 0.1, watchModeEnabled: false }),
    false
  );
});

test('shouldSendFrame sends once interval elapsed and change exceeds threshold', () => {
  assert.equal(
    shouldSendFrame({ forced: false, msSinceLastSent: 5000, minIntervalMs: 2000, diffRatio: 0.2, changeThreshold: 0.1, watchModeEnabled: true }),
    true
  );
  assert.equal(
    shouldSendFrame({ forced: false, msSinceLastSent: 5000, minIntervalMs: 2000, diffRatio: 0.05, changeThreshold: 0.1, watchModeEnabled: true }),
    false
  );
});

test('formatLatency formats milliseconds and seconds', () => {
  assert.equal(formatLatency(null), '—');
  assert.equal(formatLatency(NaN), '—');
  assert.equal(formatLatency(450), '450 ms');
  assert.equal(formatLatency(1230), '1.2 秒');
});
