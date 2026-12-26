// Read ZIP32 central records from a bounded tail or a complete workbook.
export function zipDirectory(data, start, limit) {
  const u16 = at => data.getUint16(at, true), u32 = at => data.getUint32(at, true);
  let end = data.byteLength - 22;
  while (end >= 0 && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== data.byteLength)) end--;
  if (end < 0 || u32(end + 4) !== 0) return null;
  const count = u16(end + 10);
  let pos = u32(end + 16) - start;
  if (pos < 0 || pos + u32(end + 12) !== end || count === 65535) return null;
  const entries = [], decoder = new TextDecoder();
  for (let i = 0; i < Math.min(count, limit); i++) {
    if (pos + 46 > end || u32(pos) !== 0x02014b50) return null;
    const header = pos;
    const length = u16(pos + 28), name = pos + 46;
    pos = name + length + u16(pos + 30) + u16(pos + 32);
    if (pos > end) return null;
    entries.push({
      name: decoder.decode(new Uint8Array(data.buffer, data.byteOffset + name, length)),
      flags: u16(header + 8), method: u16(header + 10), compressed: u32(header + 20),
      size: u32(header + 24), offset: u32(header + 42),
    });
  }
  if (count <= limit && pos !== end) return null;
  return { count, entries };
}
