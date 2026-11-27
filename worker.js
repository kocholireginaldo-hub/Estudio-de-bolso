// Processamento pesado fora da interface.
import { analyze, reduceNoise, shiftVoice, encodeWav, peaksOf } from './dsp.js';
import { encodeMp3 } from './mp3-encoder.js';

const tasks = {
  analyze: ({ channels, sampleRate }) => analyze(channels, sampleRate),
  peaks: ({ channels }) => peaksOf(channels),
  denoise: ({ channels, sampleRate, options }) => reduceNoise(channels, sampleRate, options),
  shift: ({ channels, sampleRate, options }) => shiftVoice(channels, sampleRate, options),
  wav: ({ channels, sampleRate, bits }) => encodeWav(channels, sampleRate, bits),
  mp3: ({ channels, sampleRate, kbps }, progress) => encodeMp3(channels, sampleRate, kbps, progress),
};

self.onmessage = (e) => {
  const { id, task, args } = e.data;
  try {
    const result = tasks[task](args, (p) => self.postMessage({ id, progress: p }));
    const transfer = [];
    if (ArrayBuffer.isView(result)) transfer.push(result.buffer);
    else if (Array.isArray(result)) for (const r of result) if (ArrayBuffer.isView(r)) transfer.push(r.buffer);
    self.postMessage({ id, result }, transfer);
  } catch (err) {
    self.postMessage({ id, error: err.message || String(err) });
  }
};
