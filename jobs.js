// Fila de tarefas do Worker. Os canais são copiados; o chamador mantém os originais.
let worker = null, seq = 0;
const pending = new Map();

function ensure() {
  if (worker) return worker;
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (e) => {
    const { id, result, error, progress } = e.data, job = pending.get(id);
    if (!job) return;
    if (progress !== undefined) return job.onProgress?.(progress);
    pending.delete(id);
    error ? job.reject(new Error(error)) : job.resolve(result);
  };
  worker.onerror = (e) => {
    for (const j of pending.values()) j.reject(new Error(e.message || 'Falha no processador de áudio.'));
    pending.clear(); worker.terminate(); worker = null;
  };
  return worker;
}

export function runJob(task, args, onProgress) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject, onProgress });
    const copy = { ...args };
    const transfer = [];
    if (args.channels) copy.channels = args.channels.map((c) => { const x = new Float32Array(c); transfer.push(x.buffer); return x; });
    ensure().postMessage({ id, task, args: copy }, transfer);
  });
}

export const channelsOf = (buffer) => Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
