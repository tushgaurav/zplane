import { strToU8, Zip, ZipDeflate } from 'fflate'
import { checkMesh } from './mesh'

export function export3MF(triangles: Float32Array): Blob {
  checkMesh(triangles)
  const header = '<?xml version="1.0" encoding="UTF-8"?>'
  const chunks: BlobPart[] = []
  const zip = new Zip((error, chunk) => {
    if (error) throw error
    chunks.push(chunk as Uint8Array<ArrayBuffer>)
  })
  function entry(name: string, contents: string, final = true) {
    const file = new ZipDeflate(name, { level: 3 })
    zip.add(file)
    file.push(strToU8(header + contents), final)
    return file
  }
  entry(
    '[Content_Types].xml',
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
  </Types>`,
  )
  entry(
    '_rels/.rels',
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
    <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
  </Relationships>`,
  )
  const model = entry(
    '3D/3dmodel.model',
    `
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <metadata name="Application">Zplane</metadata>
  <resources><object id="1" type="model"><mesh><vertices>`,
    false,
  )

  // Compress XML incrementally so a large mesh never needs a second full text copy.
  let pending = ''
  function write(xml: string) {
    pending += xml
    if (pending.length >= 256 * 1024) {
      model.push(strToU8(pending))
      pending = ''
    }
  }
  // 3MF requires adjacent triangles to reference the same vertices.
  const lookup = new Map<string, number>()
  const indices = new Uint32Array(triangles.length / 3)
  for (let i = 0; i < triangles.length; i += 3) {
    const x = triangles[i],
      y = triangles[i + 1],
      z = triangles[i + 2]
    const key = `${x} ${y} ${z}`
    let index = lookup.get(key)
    if (index === undefined) {
      index = lookup.size
      lookup.set(key, index)
      write(`<vertex x="${x}" y="${y}" z="${z}"/>`)
    }
    indices[i / 3] = index
  }
  lookup.clear()
  write('</vertices><triangles>')
  for (let i = 0; i < indices.length; i += 3) {
    write(`<triangle v1="${indices[i]}" v2="${indices[i + 1]}" v3="${indices[i + 2]}"/>`)
  }
  write('</triangles></mesh></object></resources><build><item objectid="1"/></build></model>')
  model.push(strToU8(pending), true)
  zip.end()
  return new Blob(chunks, { type: 'model/3mf' })
}
