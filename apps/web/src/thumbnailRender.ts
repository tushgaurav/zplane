import * as T from 'three'
import { placement, type Part } from './project'
import type { Size } from './io/thumbnails'

// Render any plate's parts to PNG with a renderer of its own, so exporting a plate
// that is not on screen never touches the user's view, camera or canvas.
export async function renderThumbnails(parts: Part[], color: string, sizes: Size[]) {
  const shown = parts.filter((p) => !p.hidden)
  if (!shown.length || !sizes.length) return []
  const canvas = document.createElement('canvas')
  const renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true })
  const scene = new T.Scene()
  const material = new T.MeshStandardMaterial({ color, roughness: 0.62, metalness: 0.04 })
  const box = new T.Box3()
  for (const part of shown) {
    const mesh = new T.Mesh(part.geometry, material)
    mesh.matrixAutoUpdate = false
    mesh.matrix.copy(placement(part).matrix)
    mesh.updateMatrixWorld(true)
    scene.add(mesh)
    box.expandByObject(mesh)
  }
  const sun = new T.DirectionalLight(0xffffff, 2.1)
  sun.position.set(-0.6, -1, 1.4)
  scene.add(new T.HemisphereLight(0xffffff, 0x5d6780, 1.5), sun)
  const center = box.getCenter(new T.Vector3())
  const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 10000)
  camera.up.set(0, 0, 1)
  camera.position.set(0.56, -1, 0.59).normalize().multiplyScalar(2000).add(center)
  camera.lookAt(center)
  camera.updateMatrixWorld(true)
  // The extent of the parts' bounds as the camera sees them.
  const view = new T.Box3()
  for (let i = 0; i < 8; i++) {
    const corner = new T.Vector3(
      i & 1 ? box.max.x : box.min.x,
      i & 2 ? box.max.y : box.min.y,
      i & 4 ? box.max.z : box.min.z,
    )
    view.expandByPoint(corner.applyMatrix4(camera.matrixWorldInverse))
  }
  const target = document.createElement('canvas')
  const out: Uint8Array[] = []
  try {
    for (const [w, h] of sizes) {
      // Supersample, then let the 2D canvas filter it down.
      const scale = Math.min(4, Math.floor(1024 / Math.max(w, h)))
      renderer.setSize(w * scale, h * scale, false)
      const width = view.max.x - view.min.x,
        height = view.max.y - view.min.y
      const half = Math.max(width / w, height / h) * 0.54
      const cx = (view.max.x + view.min.x) / 2,
        cy = (view.max.y + view.min.y) / 2
      Object.assign(camera, {
        left: cx - half * w,
        right: cx + half * w,
        top: cy + half * h,
        bottom: cy - half * h,
      })
      camera.updateProjectionMatrix()
      renderer.setClearColor(0x000000, 0)
      renderer.render(scene, camera)
      target.width = w
      target.height = h
      const g = target.getContext('2d')!
      g.clearRect(0, 0, w, h)
      g.imageSmoothingQuality = 'high'
      g.drawImage(canvas, 0, 0, w, h)
      const blob = await new Promise<Blob | null>((done) => target.toBlob(done, 'image/png'))
      if (!blob) throw new Error('Could not encode a thumbnail.')
      out.push(new Uint8Array(await blob.arrayBuffer()))
    }
  } finally {
    material.dispose()
    renderer.dispose()
    renderer.forceContextLoss()
  }
  return out
}
