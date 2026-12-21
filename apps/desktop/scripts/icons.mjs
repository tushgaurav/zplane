// Draws the app and document icons in build/ from the brand mark, apps/web/public/mark.svg.
// Run `npm run icons -w @zplane/desktop` after changing the mark, look at build/icon-preview.png,
// and commit what changed under build/. The packaged app only reads the committed files, so
// building on Windows or Linux never runs this.
//
// Every size is drawn from vectors at its own pixel size by Playwright's Chromium, not scaled
// down from a large picture, so small icons stay sharp. macOS files are put together with
// iconutil, so the macOS icon needs a Mac. Windows .ico files are written here.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, 'build')

/** The mark's outlines. The first one is the face of the Z and any others are its extruded
 * sides, drawn a shade darker so the icon shows the depth the flat mark only hints at. */
function readMark() {
  const svg = readFileSync(join(root, '..', 'web', 'public', 'mark.svg'), 'utf8')
  const viewBox = svg
    .match(/viewBox="([^"]+)"/)?.[1]
    .split(/[\s,]+/)
    .map(Number)
  const d = svg.match(/<path[^>]*\sd="([^"]+)"/)?.[1]
  if (!viewBox || viewBox.length !== 4 || !d) throw new Error('mark.svg should have a viewBox and one path')
  const [x, y, width, height] = viewBox
  const parts = d.match(/M[^M]+/gi) ?? [d]
  return { x, y, width, height, face: parts[0], sides: parts.slice(1).join('') }
}
const mark = readMark()

const blue = { top: '#5683ff', middle: '#315cf6', bottom: '#2146d6', deep: '#0f2a8a' }

/** A rounded square with continuous corners like Apple's icon shape: the curve starts further
 * along each edge than a circular arc would and eases into it. Constants from Apple's corner
 * as measured by PaintCode. */
function squircle(x, y, size, radius) {
  const r = Math.min(radius, size / 2 / 1.52866483)
  const corner = (cx, cy, sx, sy) => {
    // One corner from the end of the horizontal edge to the start of the vertical one, with
    // (sx, sy) pointing from the corner into the shape.
    const p = (a, b) => `${(cx + sx * a * r).toFixed(3)} ${(cy + sy * b * r).toFixed(3)}`
    return [
      `L${p(1.52866483, 0)}`,
      `C${p(1.08849323, 0)} ${p(0.86840689, 0)} ${p(0.66993427, 0.065496)}`,
      `L${p(0.63149399, 0.074911)}`,
      `C${p(0.37282392, 0.16905899)} ${p(0.16906013, 0.37282401)} ${p(0.07491176, 0.63149399)}`,
      `C${p(0, 0.86840701)} ${p(0, 1.08849299)} ${p(0, 1.52866483)}`,
    ].join(' ')
  }
  const mirror = (cx, cy, sx, sy) => {
    // The same corner walked the other way: from the vertical edge to the horizontal one.
    const p = (a, b) => `${(cx + sx * a * r).toFixed(3)} ${(cy + sy * b * r).toFixed(3)}`
    return [
      `L${p(0, 1.52866483)}`,
      `C${p(0, 1.08849299)} ${p(0, 0.86840701)} ${p(0.07491176, 0.63149399)}`,
      `C${p(0.16906013, 0.37282401)} ${p(0.37282392, 0.16905899)} ${p(0.63149399, 0.074911)}`,
      `L${p(0.66993427, 0.065496)}`,
      `C${p(0.86840689, 0)} ${p(1.08849323, 0)} ${p(1.52866483, 0)}`,
    ].join(' ')
  }
  const e = x + size
  const b = y + size
  return [
    `M${(x + 1.52866483 * r).toFixed(3)} ${y}`,
    corner(e, y, -1, 1),
    mirror(e, b, -1, -1),
    corner(x, b, 1, -1),
    mirror(x, y, 1, 1),
    'Z',
  ].join(' ')
}

const roundedRect = (x, y, size, r) =>
  `M${x + r} ${y}H${x + size - r}A${r} ${r} 0 0 1 ${x + size} ${y + r}V${y + size - r}A${r} ${r} 0 0 1 ${x + size - r} ${y + size}H${x + r}A${r} ${r} 0 0 1 ${x} ${y + size - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`

/** The face's bounds in the mark's units, measured by the browser once it is open. */
let faceBox = { x: 0, y: 0, width: 1, height: 1 }

/** The mark, scaled to `width` and centered on (cx, cy). Small icons get only the face of the
 * Z, `pixels` tall: at a few pixels the gaps that separate the extruded sides blur into one
 * shape. Its bars are a quarter of its height, so a height in multiples of 4 puts every bar
 * on whole pixels. */
function markGroup(cx, cy, width, { face, sides, pixels, shadow }) {
  let scale = width / mark.width
  let tx = cx - (mark.x + mark.width / 2) * scale
  let ty = cy - (mark.y + mark.height / 2) * scale
  if (pixels) {
    scale = pixels / faceBox.height
    tx = Math.round(cx - (faceBox.width * scale) / 2) - faceBox.x * scale
    ty = Math.round(cy - pixels / 2) - faceBox.y * scale
  }
  // The shadow goes on an outer group so its filter region is in icon pixels, not mark units.
  return `<g${shadow ? ` filter="url(#${shadow})"` : ''}><g transform="translate(${tx.toFixed(3)} ${ty.toFixed(3)}) scale(${scale.toFixed(5)})">
    ${pixels || !mark.sides ? '' : `<path d="${mark.sides}" fill="${sides}"/>`}
    <path d="${mark.face}" fill="${face}"/>
  </g></g>`
}

/** A height in whole multiples of 4 pixels near `target`. */
const quarters = (target) => 4 * Math.max(1, Math.round(target / 4))

/** The app icon. `mac` follows Apple's template: an 824 px tile with continuous corners and a
 * soft shadow, centered in 1024 px. Windows and Linux icons fill almost the whole canvas with a
 * plainly rounded tile, as icons do there. */
function appIcon(size, platform) {
  const mac = platform === 'mac'
  const small = size <= 32
  const u = size / 1024
  // Up to 64 px the tile's edges are put on whole pixels so they stay sharp.
  const crisp = size <= 64
  const exact = size * (mac ? 824 / 1024 : small ? 0.9 : 944 / 1024)
  const at = crisp ? (mac ? Math.floor : Math.round)((size - exact) / 2) : (size - exact) / 2
  const tile = size - 2 * at
  const corner = tile * (mac ? 185.4 / 824 : small ? 0.2 : 0.22)
  // The tile sits a touch above center on a Mac to leave room for its shadow, as Apple's do.
  const top = mac && !crisp ? at - 6 * u : at
  const shape = mac ? squircle(at, top, tile, corner) : roundedRect(at, top, tile, corner)
  const cx = size / 2
  const cy = top + tile / 2
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <defs>
    <linearGradient id="fill" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${blue.top}"/>
      <stop offset="0.55" stop-color="${blue.middle}"/>
      <stop offset="1" stop-color="${blue.bottom}"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.5" cy="0" r="0.9">
      <stop offset="0" stop-color="#fff" stop-opacity="0.22"/>
      <stop offset="1" stop-color="#fff" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="rim" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#fff" stop-opacity="0.45"/>
      <stop offset="0.25" stop-color="#fff" stop-opacity="0.08"/>
      <stop offset="0.8" stop-color="#000" stop-opacity="0.05"/>
      <stop offset="1" stop-color="#000" stop-opacity="0.22"/>
    </linearGradient>
    <filter id="tileShadow" filterUnits="userSpaceOnUse" x="0" y="0" width="${size}" height="${size}">
      <feDropShadow dx="0" dy="${10 * u}" stdDeviation="${12 * u}" flood-color="#000" flood-opacity="0.3"/>
    </filter>
    <filter id="markShadow" filterUnits="userSpaceOnUse" x="0" y="0" width="${size}" height="${size}">
      <feDropShadow dx="0" dy="${10 * u}" stdDeviation="${12 * u}" flood-color="${blue.deep}" flood-opacity="0.4"/>
    </filter>
    <clipPath id="clip"><path d="${shape}"/></clipPath>
  </defs>
  <path d="${shape}" fill="url(#fill)"${mac && !small ? ' filter="url(#tileShadow)"' : ''}/>
  <g clip-path="url(#clip)">
    <rect x="0" y="0" width="${size}" height="${size}" fill="url(#glow)"/>
    ${markGroup(cx, cy + (small ? 0 : 4 * u), tile * 0.58, { face: '#fff', sides: '#b8c9ff', pixels: small ? quarters(tile * 0.58) : undefined, shadow: small ? undefined : 'markShadow' })}
  </g>
  ${small ? '' : `<path d="${shape}" fill="none" stroke="url(#rim)" stroke-width="${Math.max(1, 3 * u)}" clip-path="url(#clip)"/>`}
</svg>`
}

/** The .zplane document: a sheet of paper with a folded corner. On a Mac it carries the app
 * icon and the extension in gray, the way macOS draws documents of every other app since Big
 * Sur. On Windows it carries the mark, as document icons there do. */
function documentIcon(size, platform) {
  const mac = platform === 'mac'
  const u = size / 1024
  const small = size <= 32
  // Paper size and place, from macOS's own document icon (720 by 944 in 1024) and a fuller
  // sheet on Windows.
  let w = (mac ? 720 : 800) * u
  let h = (mac ? 944 : 1000) * u
  let x = (size - w) / 2
  let y = mac ? 30 * u : (size - h) / 2
  if (size <= 64) {
    // Whole pixels, and the 1 px outline centered on a pixel row, keep small sheets sharp.
    w = Math.round(w) - 1
    h = Math.round(h) - 1
    x = Math.round(x) + 0.5
    y = Math.max(0, Math.round(y)) + 0.5
  }
  const fold = w * 0.28
  const r = w * 0.045
  const sheet = `M${x + r} ${y}H${x + w - fold}L${x + w} ${y + fold}V${y + h - r}A${r} ${r} 0 0 1 ${x + w - r} ${y + h}H${x + r}A${r} ${r} 0 0 1 ${x} ${y + h - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`
  const flap = `M${x + w - fold} ${y}V${y + fold - r}A${r} ${r} 0 0 0 ${x + w - fold + r} ${y + fold}H${x + w}Z`
  const label = mac && size >= 128
  // The app icon at about half the sheet's width, drawn from vectors at whatever size it lands.
  const tile = w * 0.52
  const art = tile * (1024 / 824)
  const tileY = y + h * 0.44
  const appArt = `<image href="data:image/svg+xml;base64,${Buffer.from(appIcon(1024, 'mac')).toString('base64')}" x="${size / 2 - art / 2}" y="${tileY - art / 2}" width="${art}" height="${art}"/>`
  const glyph = markGroup(size / 2, y + h * 0.56, w * 0.5, {
    face: blue.middle,
    sides: '#7d9bff',
    pixels: small ? quarters(w * 0.5) : undefined,
  })
  const stroke = Math.max(1, 4 * u)
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <defs>
    <linearGradient id="paper" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ffffff"/>
      <stop offset="1" stop-color="#f1f3f8"/>
    </linearGradient>
    <linearGradient id="flap" x1="0" y1="1" x2="1" y2="0">
      <stop offset="0" stop-color="#e3e8f2"/>
      <stop offset="1" stop-color="#cdd5e4"/>
    </linearGradient>
    <filter id="shadow" filterUnits="userSpaceOnUse" x="0" y="0" width="${size}" height="${size}">
      <feDropShadow dx="0" dy="${6 * u}" stdDeviation="${10 * u}" flood-color="#000" flood-opacity="0.28"/>
    </filter>
  </defs>
  <path d="${sheet}" fill="url(#paper)"${small ? '' : ' filter="url(#shadow)"'}/>
  <path d="${sheet}" fill="none" stroke="#000" stroke-opacity="${small ? 0.35 : 0.14}" stroke-width="${stroke}"/>
  <path d="${flap}" fill="url(#flap)" stroke="#000" stroke-opacity="${small ? 0.3 : 0.12}" stroke-width="${stroke}" stroke-linejoin="round"/>
  ${mac && size >= 64 ? appArt : glyph}
  ${label ? `<text x="${size / 2}" y="${y + h * 0.87}" text-anchor="middle" font-family="-apple-system, 'SF Pro Text', 'Helvetica Neue', Arial, sans-serif" font-weight="500" font-size="${120 * u}" fill="#8e8e93">ZPLANE</text>` : ''}
</svg>`
}

/** Draws each SVG at its own size and returns the PNG file and the raw RGBA pixels. */
async function rasterize(page, svg, size) {
  const { png, rgba } = await page.evaluate(
    async ({ svg, size }) => {
      const img = new Image()
      img.src = 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(svg)))
      await img.decode()
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = size
      const g = canvas.getContext('2d')
      g.drawImage(img, 0, 0, size, size)
      const pixels = g.getImageData(0, 0, size, size).data
      let binary = ''
      for (let i = 0; i < pixels.length; i += 0x8000)
        binary += String.fromCharCode(...pixels.subarray(i, i + 0x8000))
      return { png: canvas.toDataURL('image/png').split(',')[1], rgba: btoa(binary) }
    },
    { svg, size },
  )
  return { size, png: Buffer.from(png, 'base64'), rgba: Buffer.from(rgba, 'base64') }
}

/** An .ico file. Sizes up to 64 are stored as 32-bit bitmaps, which every Windows reader
 * accepts, including the one that builds the installer. 256 is stored as PNG to keep it small. */
function ico(images) {
  const blobs = images.map(({ size, png, rgba }) => {
    if (size >= 256) return png
    const header = Buffer.alloc(40)
    header.writeUInt32LE(40, 0)
    header.writeInt32LE(size, 4)
    // The height counts the colour rows and the transparency mask after them.
    header.writeInt32LE(size * 2, 8)
    header.writeUInt16LE(1, 12)
    header.writeUInt16LE(32, 14)
    const pixels = Buffer.alloc(size * size * 4)
    const maskRow = Math.ceil(size / 32) * 4
    const mask = Buffer.alloc(maskRow * size)
    for (let y = 0; y < size; y++) {
      // Bitmaps run bottom to top and store blue, green, red, alpha.
      const row = size - 1 - y
      for (let x = 0; x < size; x++) {
        const from = (y * size + x) * 4
        const to = (row * size + x) * 4
        pixels[to] = rgba[from + 2]
        pixels[to + 1] = rgba[from + 1]
        pixels[to + 2] = rgba[from]
        pixels[to + 3] = rgba[from + 3]
        if (rgba[from + 3] === 0) mask[row * maskRow + (x >> 3)] |= 0x80 >> (x & 7)
      }
    }
    return Buffer.concat([header, pixels, mask])
  })
  const directory = Buffer.alloc(6 + 16 * images.length)
  directory.writeUInt16LE(1, 2)
  directory.writeUInt16LE(images.length, 4)
  let offset = directory.length
  images.forEach(({ size }, i) => {
    const entry = 6 + 16 * i
    // A size of 256 is written as 0.
    directory.writeUInt8(size >= 256 ? 0 : size, entry)
    directory.writeUInt8(size >= 256 ? 0 : size, entry + 1)
    directory.writeUInt16LE(1, entry + 4)
    directory.writeUInt16LE(32, entry + 6)
    directory.writeUInt32LE(blobs[i].length, entry + 8)
    directory.writeUInt32LE(offset, entry + 12)
    offset += blobs[i].length
  })
  return Buffer.concat([directory, ...blobs])
}

/** An .icns file through an .iconset folder, the format iconutil reads. */
function icns(file, images) {
  const work = mkdtempSync(join(tmpdir(), 'zplane-icons-'))
  try {
    const set = join(work, 'icon.iconset')
    mkdirSync(set)
    const bySize = new Map(images.map((image) => [image.size, image.png]))
    for (const point of [16, 32, 128, 256, 512]) {
      writeFileSync(join(set, `icon_${point}x${point}.png`), bySize.get(point))
      writeFileSync(join(set, `icon_${point}x${point}@2x.png`), bySize.get(point * 2))
    }
    execFileSync('iconutil', ['--convert', 'icns', '--output', file, set])
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

/** One picture of every icon at the sizes people see, on light and dark backgrounds. */
function preview(sets) {
  const rows = sets
    .map(({ name, images }) => {
      const cells = images
        .filter(({ size }) => [16, 32, 64, 128, 256].includes(size))
        .map(
          ({ size, png }) =>
            `<img src="data:image/png;base64,${png.toString('base64')}" width="${size}" height="${size}">`,
        )
        .join('')
      return `<div class="row"><b>${name}</b><div class="light">${cells}</div><div class="dark">${cells}</div></div>`
    })
    .join('')
  return `<!doctype html><style>
    body { margin: 0; font: 13px -apple-system, sans-serif; background: #fff }
    .row { display: flex; align-items: center; gap: 16px; padding: 8px 16px }
    b { width: 90px; font-weight: 600 }
    .light, .dark { display: flex; align-items: end; gap: 14px; padding: 14px; border-radius: 10px }
    .light { background: #e9eaee } .dark { background: #1f2024 }
  </style>${rows}`
}

const browser = await chromium.launch()
try {
  const page = await browser.newPage()
  await page.setContent('<!doctype html><body></body>')
  faceBox = await page.evaluate((d) => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    path.setAttribute('d', d)
    svg.append(path)
    document.body.append(svg)
    const { x, y, width, height } = path.getBBox()
    svg.remove()
    return { x, y, width, height }
  }, mark.face)
  const draw = (icon, platform, sizes) =>
    Promise.all(sizes.map((size) => rasterize(page, icon(size, platform), size)))

  mkdirSync(join(out, 'icons'), { recursive: true })
  const macSizes = [16, 32, 64, 128, 256, 512, 1024]
  const winSizes = [16, 20, 24, 32, 40, 48, 64, 256]
  const linuxSizes = [16, 24, 32, 48, 64, 128, 256, 512]

  const mac = await draw(appIcon, 'mac', macSizes)
  icns(join(out, 'icon.icns'), mac)
  writeFileSync(join(out, 'icon.png'), mac.at(-1).png)

  const win = await draw(appIcon, 'win', winSizes)
  writeFileSync(join(out, 'icon.ico'), ico(win))

  const linux = await draw(appIcon, 'linux', linuxSizes)
  for (const { size, png } of linux) writeFileSync(join(out, 'icons', `${size}x${size}.png`), png)

  const macDocument = await draw(documentIcon, 'mac', macSizes)
  icns(join(out, 'document.icns'), macDocument)
  const winDocument = await draw(documentIcon, 'win', winSizes)
  writeFileSync(join(out, 'document.ico'), ico(winDocument))

  await page.setViewportSize({ width: 1500, height: 400 })
  await page.setContent(
    preview([
      { name: 'macOS', images: mac },
      { name: 'Windows', images: win },
      { name: 'Document', images: macDocument },
      { name: 'Windows doc', images: winDocument },
    ]),
  )
  await page.screenshot({ path: join(out, 'icon-preview.png'), fullPage: true })
  console.log('Icons written to ' + out)
} finally {
  await browser.close()
}
