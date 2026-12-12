const BASE64_CHARS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function bytesToBase64(bytes) {
  let result = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : undefined;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : undefined;
    const triplet = (b0 << 16) | ((b1 ?? 0) << 8) | (b2 ?? 0);
    result += BASE64_CHARS[(triplet >> 18) & 0x3f];
    result += BASE64_CHARS[(triplet >> 12) & 0x3f];
    result += b1 === undefined ? '=' : BASE64_CHARS[(triplet >> 6) & 0x3f];
    result += b2 === undefined ? '=' : BASE64_CHARS[triplet & 0x3f];
  }
  return result;
}

export function base64ToBytes(base64) {
  const cleaned = base64.replace(/=+$/, '');
  const bytes = [];
  let buffer = 0;
  let bits = 0;
  for (const char of cleaned) {
    const value = BASE64_CHARS.indexOf(char);
    if (value === -1) continue;
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  return new Uint8Array(bytes);
}

function floatSampleToInt16(sample) {
  const s = Math.max(-1, Math.min(1, sample));
  return Math.round(s < 0 ? s * 0x8000 : s * 0x7fff);
}

export function float32ToInt16(float32Input) {
  const result = new Int16Array(float32Input.length);
  for (let i = 0; i < float32Input.length; i++) {
    result[i] = floatSampleToInt16(float32Input[i]);
  }
  return result;
}

export function resampleTo16kPCM16(float32Input, sourceSampleRate) {
  const targetRate = 16000;
  if (sourceSampleRate === targetRate) {
    return float32ToInt16(float32Input);
  }
  const ratio = sourceSampleRate / targetRate;
  const newLength = Math.max(1, Math.round(float32Input.length / ratio));
  const result = new Int16Array(newLength);
  for (let i = 0; i < newLength; i++) {
    const srcIndex = i * ratio;
    const srcIndexFloor = Math.floor(srcIndex);
    const srcIndexCeil = Math.min(srcIndexFloor + 1, float32Input.length - 1);
    const frac = srcIndex - srcIndexFloor;
    const sample =
      float32Input[srcIndexFloor] * (1 - frac) + float32Input[srcIndexCeil] * frac;
    result[i] = floatSampleToInt16(sample);
  }
  return result;
}

export function int16ArrayToBase64(int16Array) {
  const bytes = new Uint8Array(int16Array.buffer, int16Array.byteOffset, int16Array.byteLength);
  return bytesToBase64(bytes);
}

export function base64PCM16ToFloat32(base64) {
  const bytes = base64ToBytes(base64);
  const usableLength = Math.floor(bytes.length / 2) * 2;
  const int16 = new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + usableLength));
  const float32 = new Float32Array(int16.length);
  for (let i = 0; i < int16.length; i++) {
    float32[i] = int16[i] / 0x8000;
  }
  return float32;
}

export function buildSystemInstructionText(prefs = {}) {
  const lines = [
    'あなたは視覚障害のある利用者の「目」として働く音声アシスタントです。',
    'カメラに映っている状況を、短く具体的な日本語で説明してください。',
    '自動販売機が映っている場合は、ボタンを左から順に、商品名、あたたかい/つめたいの表示、売り切れかどうかを伝えてください。',
    'ボタンや物の位置は「左から2番目」のように、手を伸ばす場所がわかるように伝えてください。',
  ];
  lines.push(
    prefs.skipPrice
      ? '価格は聞かれない限り伝えないでください。'
      : '価格がわかる場合は併せて伝えてください。'
  );
  lines.push(
    prefs.proactive
      ? '聞かれる前でも、安全や次の行動に関わる変化(段差、新しい表示、信号など)に気づいたら自分から話してください。'
      : '聞かれたときにだけ説明してください。自分から話しかけないでください。'
  );
  lines.push('説明は一文か二文程度の短い文章にまとめてください。');
  return lines.join('\n');
}

export function buildSetupMessage({
  model,
  systemInstructionText,
  voiceName = 'Kore',
  responseModalities = ['AUDIO'],
  enableOutputTranscription = true,
  enableInputTranscription = true,
}) {
  if (!model) throw new Error('model is required');
  if (!systemInstructionText) throw new Error('systemInstructionText is required');
  const setup = {
    model: model.startsWith('models/') ? model : `models/${model}`,
    generationConfig: {
      responseModalities,
      speechConfig: {
        voiceConfig: { prebuiltVoiceConfig: { voiceName } },
      },
    },
    systemInstruction: {
      parts: [{ text: systemInstructionText }],
    },
  };
  if (enableOutputTranscription) setup.outputAudioTranscription = {};
  if (enableInputTranscription) setup.inputAudioTranscription = {};
  return { setup };
}

export function buildAudioChunkMessage(base64Data, sampleRate = 16000) {
  return {
    realtimeInput: {
      audio: { mimeType: `audio/pcm;rate=${sampleRate}`, data: base64Data },
    },
  };
}

export function buildVideoChunkMessage(base64Data) {
  return {
    realtimeInput: {
      video: { mimeType: 'image/jpeg', data: base64Data },
    },
  };
}

export function buildDescribeTurnMessage(base64ImageData, questionText) {
  return {
    clientContent: {
      turns: [
        {
          role: 'user',
          parts: [
            { inlineData: { mimeType: 'image/jpeg', data: base64ImageData } },
            { text: questionText },
          ],
        },
      ],
      turnComplete: true,
    },
  };
}

export function parseServerMessage(raw) {
  let json;
  try {
    json = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    return { type: 'error', message: 'サーバーからの応答を解釈できませんでした' };
  }
  if (!json || typeof json !== 'object') {
    return { type: 'error', message: 'サーバーからの応答を解釈できませんでした' };
  }
  if (json.setupComplete) {
    return { type: 'setupComplete' };
  }
  if (json.serverContent) {
    const sc = json.serverContent;
    const events = [];
    const parts = sc.modelTurn?.parts ?? [];
    for (const part of parts) {
      if (part.inlineData?.data) {
        events.push({ type: 'audioChunk', mimeType: part.inlineData.mimeType, data: part.inlineData.data });
      }
      if (typeof part.text === 'string' && part.text.length > 0) {
        events.push({ type: 'text', text: part.text });
      }
    }
    if (typeof sc.outputTranscription?.text === 'string') {
      events.push({ type: 'outputTranscription', text: sc.outputTranscription.text });
    }
    if (typeof sc.inputTranscription?.text === 'string') {
      events.push({ type: 'inputTranscription', text: sc.inputTranscription.text });
    }
    if (sc.interrupted) events.push({ type: 'interrupted' });
    if (sc.turnComplete) events.push({ type: 'turnComplete' });
    if (events.length === 0) return { type: 'empty' };
    return { type: 'batch', events };
  }
  if (json.toolCall) return { type: 'toolCall', toolCall: json.toolCall };
  if (json.goAway) return { type: 'goAway', goAway: json.goAway };
  if (json.sessionResumptionUpdate) {
    return { type: 'sessionResumptionUpdate', sessionResumptionUpdate: json.sessionResumptionUpdate };
  }
  if (json.error) {
    const message = typeof json.error === 'string' ? json.error : json.error.message || JSON.stringify(json.error);
    return { type: 'serverError', message, raw: json.error };
  }
  return { type: 'unknown', raw: json };
}

export function computeDiffRatio(prevSamples, nextSamples, perSamplePixelThreshold = 24) {
  if (!prevSamples || !nextSamples || prevSamples.length !== nextSamples.length || nextSamples.length === 0) {
    return 1;
  }
  let changed = 0;
  for (let i = 0; i < nextSamples.length; i++) {
    if (Math.abs(nextSamples[i] - prevSamples[i]) > perSamplePixelThreshold) changed++;
  }
  return changed / nextSamples.length;
}

export function shouldSendFrame({ forced, msSinceLastSent, minIntervalMs, diffRatio, changeThreshold, watchModeEnabled }) {
  if (forced) return true;
  if (msSinceLastSent < minIntervalMs) return false;
  if (!watchModeEnabled) return false;
  return diffRatio >= changeThreshold;
}

export function formatLatency(ms) {
  if (ms == null || Number.isNaN(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(1)} 秒`;
}
