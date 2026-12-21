// Checks of the STL files the page sends, made before anything is written to disk.

export interface StlInfo {
  triangles: number
  min: [number, number, number]
  max: [number, number, number]
}

export type StlCheck =
  { ok: true; info: StlInfo } | { ok: false; problem: 'format' | 'empty' | 'coordinates' }

/** Reads a binary STL's triangle count and bounds. A binary STL is an 80-byte header, a u32
 * triangle count and 50 bytes per triangle (a normal, three corners and two spare bytes). */
export function inspectStl(bytes: Uint8Array): StlCheck {
  if (bytes.byteLength < 84) return { ok: false, problem: 'format' }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const triangles = view.getUint32(80, true)
  if (bytes.byteLength !== 84 + 50 * triangles) return { ok: false, problem: 'format' }
  if (triangles === 0) return { ok: false, problem: 'empty' }
  const min: [number, number, number] = [Infinity, Infinity, Infinity]
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]
  for (let t = 0, at = 96; t < triangles; t++, at += 50) {
    for (let corner = 0; corner < 36; corner += 12) {
      for (let axis = 0; axis < 3; axis++) {
        const v = view.getFloat32(at + corner + axis * 4, true)
        if (!Number.isFinite(v)) return { ok: false, problem: 'coordinates' }
        if (v < min[axis]) min[axis] = v
        if (v > max[axis]) max[axis] = v
      }
    }
  }
  return { ok: true, info: { triangles, min, max } }
}
