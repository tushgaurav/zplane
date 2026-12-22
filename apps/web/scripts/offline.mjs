// Derive the offline manifest from the completed production build, including
// hashed WASM and worker entry points that the first page load may not request.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

// Workspaces hoist dependencies to the repository root, so each package is looked up from here upward.
function packageRoot(name) {
  for (let dir = resolve('.'); ; dir = dirname(dir)) {
    const root = join(dir, 'node_modules', name)
    if (existsSync(join(root, 'package.json'))) return root + '/'
    if (dir === dirname(dir)) throw new Error('Cannot find the installed package ' + name)
  }
}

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
  const root = packageRoot(name)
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
// The other files are the desktop app's own screens and its slicing with OrcaSlicer, which a
// browser never loads.
const lazy = files.filter((path) =>
  /^\/assets\/(filaments|run|OrcaSetup|Notices)-[\w-]+\.(js|css)$/.test(path),
)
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
