import { test } from 'node:test'
import assert from 'node:assert/strict'
import { strToU8, zipSync } from 'fflate'
import 'fake-indexeddb/auto'
import { BoxGeometry } from 'three'
import { autosave, export3MF, exportSTL, importModel, loadProject, restore, saveProject } from './index'

function file(name: string, data: string | Blob) {
  return new File([data], name)
}

const box = new BoxGeometry(12, 8, 10).toNonIndexed().translate(0, 0, 5)
const points = box.getAttribute('position').array as Float32Array

test('STL and 3MF round-trip geometry and preserve winding', async () => {
  const stl = exportSTL(points)
  assert.equal(stl.size, 84 + 12 * 50)
  const threeMF = export3MF(points)
  for (const input of [file('cube.STL', stl), file('cube.3mf', threeMF)]) {
    const result = await importModel(input)
    assert.deepEqual(result.getAttribute('position').array, points)
    assert.equal(result.index, null)
    assert.deepEqual(result.boundingBox?.min.toArray(), [-6, -4, 0])
    assert.deepEqual(result.boundingBox?.max.toArray(), [6, 4, 10])
    assert.equal(result.getAttribute('normal').getX(0), 1)
  }
})

test('collapsed faces cannot shift the model off its origin', async () => {
  const withOutlier = new Float32Array(points.length + 9).fill(1000000)
  withOutlier.set(points)
  const mesh = await importModel(file('outlier.stl', exportSTL(withOutlier)))
  assert.deepEqual(mesh.getAttribute('position').array, points)
})

test('ASCII STL accepts scientific notation and ignores supplied normals', async () => {
  const tri = await importModel(
    file(
      'a.stl',
      `solid
  facet normal 0 0 -1
    outer loop
      vertex 0 0 -2
      vertex 1e+1 0 -2
      vertex 0 4 -2
    endloop
  endfacet
endsolid`,
    ),
  )
  assert.deepEqual(tri.boundingBox?.max.toArray(), [5, 2, 0])
  assert.equal(tri.getAttribute('normal').getZ(0), 1)
})

test('OBJ accepts relative indices, ignores textures and triangulates concave polygons', async () => {
  const mesh = await importModel(
    file(
      'profile.obj',
      `mtllib unused.mtl
v 0 0 3
v 0 4 3
v 2 2 3
v 4 4 3
v 4 0 3
f -5/1 -4/2 -3/3 -2/4 -1/5 # clockwise`,
    ),
  )
  assert.equal(mesh.getAttribute('position').count, 9)
  const normals = mesh.getAttribute('normal')
  for (let i = 0; i < normals.count; i++) assert.equal(normals.getZ(i), -1)
})

function packaged(root: string, models: Record<string, string> = {}) {
  const archive = zipSync({
    '_rels/.rels': strToU8(
      '<Relationships><Relationship Target="/3D/main.model" Type="foo/3dmodel"/></Relationships>',
    ),
    '3D/main.model': strToU8(root),
    ...Object.fromEntries(Object.entries(models).map(([name, data]) => [name, strToU8(data)])),
  })
  return new File([archive as Uint8Array<ArrayBuffer>], 'assembly.3mf')
}

test('3MF preserves nested transforms, production extension, units and mirror winding', async () => {
  const mesh = await importModel(
    packaged(
      `
    <model unit="inch" xmlns:p="production"><resources>
      <object id="2"><components>
        <component objectid="1" p:path="Objects/p.model"/>
        <component objectid="1" p:path="/3D/Objects/p.model" transform="-1 0 0 0 1 0 0 0 1 3 0 1"/>
      </components></object>
    </resources><build>
      <item objectid="2" transform="0 1 0 -1 0 0 0 0 1 0 0 0"/>
      <item objectid="2" printable="0"/>
    </build></model>`,
      {
        '3D/Objects/p.model': `<model unit="inch"><resources>
      <object id="1"><mesh><vertices>
        <vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/>
      </vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object>
    </resources></model>`,
      },
    ),
  )
  assert.equal(mesh.getAttribute('position').count, 6)
  assert.equal(mesh.getAttribute('normal').getZ(3), 1)
  assert.deepEqual(
    mesh.boundingBox?.max.toArray().map((n) => +n.toFixed(2)),
    [12.7, 38.1, 25.4],
  )
})

test('malformed meshes fail before reaching the slicer', async () => {
  for (const bad of [
    file('fake.jpg', 'Not a model'),
    file('bad.stl', exportSTL(points).slice(0, -1)),
    file('bad.obj', 'v 0 0 0\nf 1 1 3'),
    file('empty.obj', 'v 0 0 0\nf 1 1 1'),
    file('bad.3mf', 'broken'),
    packaged(
      '<model><resources><object id="1"><components><component objectid="1"/></components></object></resources><build><item objectid="1"/></build></model>',
    ),
  ])
    await assert.rejects(importModel(bad))
  assert.throws(() => exportSTL(new Float32Array([0, 0, 0])))
  assert.throws(() => export3MF(new Float32Array(9).fill(Infinity)))
})

test('project round trip handles views, Unicode, empty scenes and corrupt bytes', async () => {
  for (const geometries of [{ box: points, one: points.subarray(9, 18) }, Object.create(null)]) {
    const state = { name: 'はな 🌱', hidden: [true], settings: { nozzle: 0.4 } }
    const project = saveProject({ state, geometries })
    const loaded = await loadProject(project)
    assert.deepEqual(loaded.state, state)
    assert.deepEqual({ ...loaded.geometries }, { ...geometries })
    await assert.rejects(loadProject(project.slice(0, -1)))
    const bytes = new Uint8Array(await project.arrayBuffer())
    bytes[bytes.length - 1] ^= 1
    await assert.rejects(loadProject(new Blob([bytes])))
  }
})

test('autosave restores a separate snapshot and retains the latest edit', async () => {
  assert.equal(await restore(), null)
  const first = autosave({ state: 0, geometries: {} })
  const second = autosave({ state: 1, geometries: { box: points } })
  await Promise.all([first, second])
  const loaded = await restore()
  assert.deepEqual(loaded, { state: 1, geometries: { box: points } })
  assert.notEqual(loaded?.geometries.box.buffer, points.buffer)
})
