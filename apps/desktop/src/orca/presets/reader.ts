/** Thrown for a preset file Zplane cannot read: damaged, cut short, or written by a newer
 * OrcaSlicer in a format this reader does not know. */
export class PresetFormatError extends Error {
  override name = 'PresetFormatError'
}

const decoder = new TextDecoder('utf-8')

/** Reads cereal's little-endian binary archive format, checking every length against the bytes
 * that are left. A count is accepted only when that many of its smallest possible items could
 * still fit, so a damaged length fails at once instead of looping or allocating for ever. */
export class Reader {
  offset: number
  private readonly view: DataView

  constructor(
    private readonly bytes: Uint8Array,
    offset = 0,
    private readonly end = bytes.length,
  ) {
    this.offset = offset
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  }

  get remaining() {
    return this.end - this.offset
  }

  private need(n: number) {
    if (n > this.remaining) throw new PresetFormatError(`ends early at byte ${this.offset}`)
  }

  skip(n: number) {
    this.need(n)
    this.offset += n
  }

  u8() {
    this.need(1)
    return this.bytes[this.offset++]
  }

  u16() {
    this.need(2)
    const value = this.view.getUint16(this.offset, true)
    this.offset += 2
    return value
  }

  u32() {
    this.need(4)
    const value = this.view.getUint32(this.offset, true)
    this.offset += 4
    return value
  }

  i32() {
    this.need(4)
    const value = this.view.getInt32(this.offset, true)
    this.offset += 4
    return value
  }

  f64() {
    this.need(8)
    const value = this.view.getFloat64(this.offset, true)
    this.offset += 8
    return value
  }

  u64() {
    this.need(8)
    const value = this.view.getBigUint64(this.offset, true)
    this.offset += 8
    return value
  }

  /** A u64 item count, refused unless `count * minItemBytes` bytes are left. */
  count(minItemBytes: number) {
    const at = this.offset
    const value = this.u64()
    if (value * BigInt(Math.max(1, minItemBytes)) > BigInt(this.remaining)) {
      throw new PresetFormatError(`impossible count ${value} at byte ${at}`)
    }
    return Number(value)
  }

  /** A u32 item count with the same check. */
  count32(minItemBytes: number) {
    const at = this.offset
    const value = this.u32()
    if (value * Math.max(1, minItemBytes) > this.remaining) {
      throw new PresetFormatError(`impossible count ${value} at byte ${at}`)
    }
    return value
  }

  string() {
    const length = this.count(1)
    const text = decoder.decode(this.bytes.subarray(this.offset, this.offset + length))
    this.offset += length
    return text
  }

  skipString() {
    // Not `this.offset += this.count(1)`: that would read the offset before count() moves it.
    const length = this.count(1)
    this.offset += length
  }

  strings() {
    const n = this.count(8)
    const out: string[] = []
    for (let i = 0; i < n; i++) out.push(this.string())
    return out
  }

  skipStrings() {
    const n = this.count(8)
    for (let i = 0; i < n; i++) this.skipString()
  }
}
