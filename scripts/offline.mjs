// Derive the offline manifest from the completed production build, including
// hashed WASM and worker entry points that the first page load may not request.
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'

const notices = []
for (const name of [
  'three-slicer',
  'manifold-3d',
  'three',
  'react',
  'react-dom',
  'scheduler',
  'lucide-react',
  'fflate',
  'xmlchars',
  'saxes',
  '@fontsource-variable/geist',
]) {
  const root = 'node_modules/' + name + '/'
  const pkg = JSON.parse(readFileSync(root + 'package.json', 'utf8'))
  notices.push(
    name + ' ' + pkg.version + ' (' + pkg.license + ')',
    pkg.repository?.url ?? pkg.repository ?? '',
  )
  for (const file of readdirSync(root).filter((f) => /^(license(\.txt)?|third-party-notices\.md)$/i.test(f)))
    notices.push(readFileSync(root + file, 'utf8'))
}
// 3D Text bundles Helvetiker Bold from the three.js examples, under the MgOpen license.
notices.push('Helvetiker Bold typeface (MgOpen license)', readFileSync('src/geometry/fonts/LICENSE', 'utf8'))
writeFileSync('dist/notices.txt', notices.join('\n\n'))

const files = readdirSync('dist', { recursive: true, withFileTypes: true })
  .filter((f) => f.isFile() && f.name !== 'sw.js')
  .map((f) => (f.parentPath + '/' + f.name).slice(4))
  // Social preview images are served to crawlers and aren't used in the offline editor.
  .filter((path) => !path.startsWith('/og/'))
  .sort()
// The 2.4 MB OrcaSlicer filament table is cached the first time the filament library opens.
const lazy = files.filter((path) => /^\/assets\/filaments-[\w-]+\.js$/.test(path))
const source = readFileSync('scripts/worker.js', 'utf8')
const hash = createHash('sha256').update(source)
for (const path of files) hash.update(path).update(readFileSync('dist' + path))
const cache = 'zplane-v1-' + hash.digest('hex').slice(0, 14)
writeFileSync(
  'dist/sw.js',
  'const CACHE=' +
    JSON.stringify(cache) +
    ', urls=' +
    JSON.stringify(files.filter((path) => !lazy.includes(path))) +
    ', lazy=' +
    JSON.stringify(lazy) +
    ';\n' +
    source,
)
