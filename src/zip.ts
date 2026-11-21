const encoder = new TextEncoder();
const memoryLimit = 256 * 1024 * 1024;
const zip32 = 0xffffffff;
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (0xedb88320 & -(value & 1));
  return value;
});

export class ExportMemoryLimit extends Error {
  constructor() {
    super("This ZIP exceeds the browser download limit. Select fewer items or use a browser that can save directly to disk.");
  }
}

function header(size: number, signature: number) {
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, signature, true);
  return {
    bytes,
    u16: (offset: number, value: number) => view.setUint16(offset, value, true),
    u32: (offset: number, value: number) => view.setUint32(offset, value, true),
    u64: (offset: number, value: number) => view.setBigUint64(offset, BigInt(value), true),
  };
}

function zip64Extra(values: number[]) {
  const extra = header(4 + 8 * values.length, 0);
  extra.u16(0, 1);
  extra.u16(2, 8 * values.length);
  values.forEach((value, index) => extra.u64(4 + index * 8, value));
  return extra.bytes;
}

type ZipEntry = { name: Uint8Array<ArrayBuffer>; size: number; crc: number; offset: number };

export type ZipFiles = Record<string, string | Uint8Array<ArrayBuffer> | Uint8Array<ArrayBuffer>[]>;

export class ZipArchive {
  readonly files: ZipFiles = Object.create(null);
  private readonly date = new Date();
  private readonly dosTime = (this.date.getHours() << 11) | (this.date.getMinutes() << 5) | (this.date.getSeconds() >> 1);
  private readonly dosDate = ((this.date.getFullYear() - 1980) << 9) | ((this.date.getMonth() + 1) << 5) | this.date.getDate();
  private readonly entries = new Map<string, ZipEntry>();
  private readonly output: Uint8Array<ArrayBuffer>[] = [];
  private offset = 0;

  constructor(private readonly disk: FileSystemWritableFileStream | undefined, private readonly signal: AbortSignal) {}

  private async write(bytes: Uint8Array<ArrayBuffer>) {
    this.signal.throwIfAborted();
    if (this.disk) await this.disk.write(bytes);
    else {
      if (this.offset + bytes.length > memoryLimit) throw new ExportMemoryLimit();
      this.output.push(bytes);
    }
    this.offset += bytes.length;
  }

  private local(entry: ZipEntry, reserve: boolean) {
    const large = entry.size >= zip32;
    const extra = large ? zip64Extra([entry.size, entry.size]) : new Uint8Array(reserve ? 20 : 0);
    if (reserve && !large) {
      const padding = new DataView(extra.buffer);
      padding.setUint16(0, 0xffff, true);
      padding.setUint16(2, 16, true);
    }
    const local = header(30, 0x04034b50);
    local.u16(4, large ? 45 : 20);
    local.u16(6, 0x0800);
    local.u16(10, this.dosTime);
    local.u16(12, this.dosDate);
    local.u32(14, entry.crc);
    local.u32(18, Math.min(entry.size, zip32));
    local.u32(22, Math.min(entry.size, zip32));
    local.u16(26, entry.name.length);
    local.u16(28, extra.length);
    return [local.bytes, entry.name, extra];
  }

  checkpoint(): number {
    return this.offset;
  }

  async rollback(offset: number) {
    if (!this.disk || offset === this.offset) return;
    await this.disk.truncate(offset);
    await this.disk.seek(offset);
    this.offset = offset;
    for (const [path, entry] of this.entries) {
      if (entry.offset < offset) continue;
      this.entries.delete(path);
      delete this.files[path];
    }
  }

  checkMemory() {
    if (!this.disk && this.bufferedSize() > memoryLimit) throw new ExportMemoryLimit();
  }

  private bufferedSize(): number {
    return Object.values(this.files).reduce((sum, file) => sum + (typeof file === "string"
      ? encoder.encode(file).length : file instanceof Uint8Array ? file.length : file.reduce((total, chunk) => total + chunk.length, 0)), 0);
  }

  private async add(path: string, data: AsyncIterable<Uint8Array<ArrayBuffer>>, finalPath = () => path) {
    const entry: ZipEntry = { name: encoder.encode(path), size: 0, crc: 0, offset: this.offset };
    let crc = 0xffffffff;
    const first = this.output.length;
    try {
      for (const bytes of this.local(entry, !!this.disk)) await this.write(bytes);
      for await (const chunk of data) {
        await this.write(chunk);
        entry.size += chunk.length;
        for (const byte of chunk) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
      }
      const resolved = finalPath();
      if (this.disk && resolved in this.files && this.entries.has(resolved)) {
        await this.disk.truncate(entry.offset);
        await this.disk.seek(entry.offset);
        this.offset = entry.offset;
        return resolved;
      }
      const name = encoder.encode(resolved);
      if (name.length !== entry.name.length) throw new Error("ZIP entry name size changed.");
      entry.name = name;
      entry.crc = (crc ^ 0xffffffff) >>> 0;
      const end = this.offset;
      const local = this.local(entry, !!this.disk);
      if (this.disk) {
        await this.disk.seek(entry.offset);
        this.offset = entry.offset;
        for (const bytes of local) await this.write(bytes);
        await this.disk.seek(end);
        this.offset = end;
      } else {
        for (const [index, bytes] of local.entries()) this.output[first + index] = bytes;
      }
      this.entries.set(resolved, entry);
      return resolved;
    } catch (cause) {
      if (this.disk && !this.signal.aborted) {
        await this.disk.truncate(entry.offset);
        await this.disk.seek(entry.offset);
      }
      this.offset = entry.offset;
      throw cause;
    }
  }

  async addMedia(path: string, data: AsyncIterable<Uint8Array<ArrayBuffer>>, finalPath = () => path): Promise<string> {
    if (this.disk) {
      const resolved = await this.add(path, data, finalPath);
      this.files[resolved] = [];
      return resolved;
    } else {
      const chunks: Uint8Array<ArrayBuffer>[] = [];
      let used = this.bufferedSize();
      for await (const chunk of data) {
        used += chunk.length;
        if (used > memoryLimit) throw new ExportMemoryLimit();
        chunks.push(chunk);
      }
      const resolved = finalPath();
      this.files[resolved] ??= chunks;
      return resolved;
    }
  }

  async finish(): Promise<Blob | undefined> {
    for (const [path, file] of Object.entries(this.files)) {
      if (this.entries.has(path)) continue;
      const chunks = typeof file === "string" ? [encoder.encode(file)] : file instanceof Uint8Array ? [file] : file;
      await this.add(path, (async function* () { yield* chunks; })());
    }
    const start = this.offset;
    let count = 0;
    for (const [path, entry] of this.entries) {
      if (!(path in this.files)) continue;
      const large = entry.size >= zip32;
      const distant = entry.offset >= zip32;
      const extra = large || distant ? zip64Extra([
        ...(large ? [entry.size, entry.size] : []), ...(distant ? [entry.offset] : []),
      ]) : new Uint8Array();
      const central = header(46, 0x02014b50);
      central.u16(4, extra.length ? 45 : 20);
      central.u16(6, extra.length ? 45 : 20);
      central.u16(8, 0x0800);
      central.u16(12, this.dosTime);
      central.u16(14, this.dosDate);
      central.u32(16, entry.crc);
      central.u32(20, Math.min(entry.size, zip32));
      central.u32(24, Math.min(entry.size, zip32));
      central.u16(28, entry.name.length);
      central.u16(30, extra.length);
      central.u32(42, Math.min(entry.offset, zip32));
      for (const bytes of [central.bytes, entry.name, extra]) await this.write(bytes);
      count++;
    }
    const size = this.offset - start;
    if (size >= zip32 || start >= zip32 || count >= 0xffff) {
      const record = header(56, 0x06064b50);
      record.u64(4, 44);
      record.u16(12, 45);
      record.u16(14, 45);
      record.u64(24, count);
      record.u64(32, count);
      record.u64(40, size);
      record.u64(48, start);
      const locator = header(20, 0x07064b50);
      locator.u64(8, this.offset);
      locator.u32(16, 1);
      await this.write(record.bytes);
      await this.write(locator.bytes);
    }
    const end = header(22, 0x06054b50);
    end.u16(8, Math.min(count, 0xffff));
    end.u16(10, Math.min(count, 0xffff));
    end.u32(12, Math.min(size, zip32));
    end.u32(16, Math.min(start, zip32));
    await this.write(end.bytes);
    if (this.disk) {
      await this.disk.close();
      return;
    }
    return new Blob(this.output, { type: "application/zip" });
  }
}

export class ZipSizeEstimate {
  readonly files: ZipFiles = Object.create(null);
  readonly mediaSizes = new Map<string, number>();

  add(path: string, size: number) {
    this.files[path] = "";
    this.mediaSizes.set(path, size);
  }

  get bytes(): number {
    let total = 22;
    for (const [path, file] of Object.entries(this.files)) {
      const size = this.mediaSizes.get(path) ?? (typeof file === "string"
        ? encoder.encode(file).length : file instanceof Uint8Array ? file.length : 0);
      total += size + 76 + encoder.encode(path).length * 2;
    }
    return total;
  }
}

export type ExportArchive = ZipArchive | ZipSizeEstimate;
