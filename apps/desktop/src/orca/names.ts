// OrcaSlicer names each object after the file it was loaded from, "Bracket.stl", and writes
// that name into the G-code; Klipper lists objects by it (EXCLUDE_OBJECT_DEFINE NAME=…, which
// OrcaSlicer derives itself, replacing spaces). So each part's file is named after the part.
// The name comes from the page and could be anything, so it is cut down to a safe file name.

const maxGraphemes = 80
const maxBytes = 160
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const encoder = new TextEncoder()

// Control characters, and characters that reorder text so a name can look like another.
const invisible = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g
// Separators and characters Windows does not allow in a file name.
const reserved = /[/\\:*?"<>|]/g
// Device names Windows refuses as file names, whatever follows them after a dot.
const device = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i

/** Cuts text to whole characters, emoji included, within both limits. */
function shorten(text: string) {
  let out = ''
  let count = 0
  for (const { segment } of segmenter.segment(text)) {
    if (++count > maxGraphemes || encoder.encode(out + segment).length > maxBytes) break
    out += segment
  }
  return out
}

/** A file name for one part, without its extension: no separators, nothing hidden, no leading
 * dot or dash (so it can never look like an option), and of bounded length. */
export function safeName(name: unknown) {
  let text = typeof name === 'string' ? name.normalize('NFC') : ''
  text = text.replace(invisible, '').replace(reserved, '_').replace(/\s+/g, ' ')
  text = shorten(text.replace(/^[\s.\-]+/, '')).replace(/[\s.]+$/, '')
  if (!text) return 'Part'
  return device.test(text) ? `_${text}` : text
}

/** Safe and distinct file names for the parts of one job, in order. Names that differ only in
 * case are also told apart, since the file systems of macOS and Windows treat them as one. */
export function partFileNames(names: readonly unknown[]): string[] {
  const used = new Set<string>()
  return names.map((name) => {
    const base = safeName(name)
    let candidate = base
    for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = `${base} ${n}`
    used.add(candidate.toLowerCase())
    return candidate + '.stl'
  })
}
