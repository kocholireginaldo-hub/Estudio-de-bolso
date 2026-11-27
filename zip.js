// ZIP mínimo (armazenamento sem compressão) usado pelo formato .studio e pela exportação de stems.
const TABLE = new Uint32Array(256).map((_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
export function crc32(u8, crc = 0) {
  crc = ~crc;
  for (let i = 0; i < u8.length; i++) crc = TABLE[(crc ^ u8[i]) & 255] ^ (crc >>> 8);
  return ~crc >>> 0;
}
const LIMIT = 0xfffffffe;
const enc = new TextEncoder();

/** entries: [{name, data: Blob|Uint8Array|string}] -> Blob */
export async function makeZip(entries, onProgress) {
  const parts = [], central = [];
  let offset = 0;
  const d = new Date();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const name = enc.encode(e.name);
    const data = typeof e.data === 'string' ? enc.encode(e.data) : e.data;
    const blob = data instanceof Blob ? data : new Blob([data]);
    let crc = 0;
    for (let at = 0; at < blob.size; at += 4 << 20) crc = crc32(new Uint8Array(await blob.slice(at, at + (4 << 20)).arrayBuffer()), crc);
    if (blob.size > LIMIT || offset > LIMIT) throw new Error('Pacote maior que 4 GB não é suportado.');
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x800, true);
    local.setUint16(10, time, true); local.setUint16(12, date, true); local.setUint32(14, crc, true);
    local.setUint32(18, blob.size, true); local.setUint32(22, blob.size, true); local.setUint16(26, name.length, true);
    parts.push(local.buffer, name, blob);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x800, true);
    c.setUint16(12, time, true); c.setUint16(14, date, true); c.setUint32(16, crc, true);
    c.setUint32(20, blob.size, true); c.setUint32(24, blob.size, true); c.setUint16(28, name.length, true);
    c.setUint32(42, offset, true);
    central.push(c.buffer, name);
    offset += 30 + name.length + blob.size;
    onProgress?.((i + 1) / entries.length);
  }
  const size = central.reduce((s, p) => s + p.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
  end.setUint32(12, size, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end.buffer], { type: 'application/zip' });
}

/** Retorna Map nome -> { size, blob(): Promise<Blob> } com verificação de CRC. */
export async function readZip(blob) {
  const tailStart = Math.max(0, blob.size - 65557);
  const tail = new DataView(await blob.slice(tailStart).arrayBuffer());
  let e = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) if (tail.getUint32(i, true) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error('O arquivo não é um pacote válido ou está incompleto.');
  const count = tail.getUint16(e + 10, true), size = tail.getUint32(e + 12, true), start = tail.getUint32(e + 16, true);
  if (start + size > blob.size) throw new Error('Pacote corrompido (índice fora do arquivo).');
  const cd = new DataView(await blob.slice(start, start + size).arrayBuffer());
  const out = new Map();
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > cd.byteLength || cd.getUint32(p, true) !== 0x02014b50) throw new Error('Pacote corrompido (índice inválido).');
    const method = cd.getUint16(p + 10, true), crc = cd.getUint32(p + 16, true), csize = cd.getUint32(p + 20, true), usize = cd.getUint32(p + 24, true);
    const nl = cd.getUint16(p + 28, true), xl = cd.getUint16(p + 30, true), cl = cd.getUint16(p + 32, true), off = cd.getUint32(p + 42, true);
    const name = new TextDecoder().decode(new Uint8Array(cd.buffer, p + 46, nl));
    p += 46 + nl + xl + cl;
    out.set(name, {
      size: usize,
      async blob() {
        const h = new DataView(await blob.slice(off, off + 30).arrayBuffer());
        if (h.byteLength < 30 || h.getUint32(0, true) !== 0x04034b50) throw new Error(`Entrada corrompida: ${name}`);
        const ds = off + 30 + h.getUint16(26, true) + h.getUint16(28, true);
        let data = blob.slice(ds, ds + csize);
        if (method === 8) data = await new Response(data.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
        else if (method !== 0) throw new Error(`Compressão não suportada: ${name}`);
        if (data.size !== usize) throw new Error(`Arquivo incompleto no pacote: ${name}`);
        let c = 0;
        for (let at = 0; at < data.size; at += 4 << 20) c = crc32(new Uint8Array(await data.slice(at, at + (4 << 20)).arrayBuffer()), c);
        if (c !== crc) throw new Error(`Falha de integridade (CRC) em ${name}`);
        return data;
      },
    });
  }
  return out;
}
