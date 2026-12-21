import { buildPaths } from './geometry/toolpaths'
import * as T from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { layOnFace, placement, outside, type XYZ, type Part, type Project } from './project'
import { activeIndex, plateAt, plateName, plateOffset, platesOf } from './plates'
import type { Theme } from './ThemePicker'
import type { SliceResult } from './engine'
import type { ColorMode } from './geometry/insights'

export type Tool = 'select' | 'move' | 'rotate' | 'scale' | 'face' | 'measure'
export type View = 'home' | 'top' | 'front' | 'right' | 'back' | 'left' | 'bottom'
export type SceneState = {
  theme: Theme
  project: Project
  selected: string | undefined
  tool: Tool
  grid: boolean
  preview?: SliceResult
  importedBounds?: [number, number, number, number]
  layer: number
  paths: boolean[]
  solo: boolean
  overhangs: boolean
  /** Continuous color mode and its range. Absent colors by feature. */
  color?: { mode: ColorMode; low: number; high: number }
  /** Draw the current layer up to this many moves and show the nozzle there. */
  moves?: number
}
export type MeasurementPoint = { position: XYZ; x: number; y: number }
type Events = {
  measured: (points: MeasurementPoint[]) => void
  select: (id?: string) => void
  moved: (p: Part) => void
  zoom: (zoom: number) => void
  inspect: (id: string, x: number, y: number) => void
  /** Show another plate, and select one of its objects when one was clicked. */
  plate: (index: number, id?: string) => void
  /** An object dragged from the active plate onto another one, in that plate's coordinates. */
  transfer: (p: Part, index: number) => void
}

function texture(w: number, h: number, draw: (ctx: CanvasRenderingContext2D) => void) {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  draw(c.getContext('2d')!)
  const t = new T.CanvasTexture(c)
  t.colorSpace = T.SRGBColorSpace
  t.anisotropy = 8
  return t
}
function readSceneColors() {
  const css = getComputedStyle(document.documentElement)
  const color = (name: string) => css.getPropertyValue('--' + name).trim()
  return {
    bed: color('bed'),
    grid: color('bed-grid'),
    major: color('bed-major'),
    label: color('bed-label'),
    side: color('bed-side'),
    cubeTop: color('cube-top'),
    cubeFront: color('cube-front'),
    cubeSide: color('cube-side'),
    cubeEdge: color('cube-edge'),
    cubeLabel: color('cube-label'),
    accent: color('accent'),
  }
}
function plate([width, depth]: XYZ, grid: boolean, colors: ReturnType<typeof readSceneColors>) {
  const group = new T.Group(),
    shape = new T.Shape()
  const x = width / 2,
    y = depth / 2,
    r = 3
  shape.moveTo(-x + r, -y)
  shape.lineTo(x - r, -y)
  shape.quadraticCurveTo(x, -y, x, -y + r)
  shape.lineTo(x, y - r)
  shape.quadraticCurveTo(x, y, x - r, y)
  shape.lineTo(-x + r, y)
  shape.quadraticCurveTo(-x, y, -x, y - r)
  shape.lineTo(-x, -y + r)
  shape.quadraticCurveTo(-x, -y, -x + r, -y)
  const side = new T.ExtrudeGeometry(shape, {
    depth: 1.45,
    bevelEnabled: true,
    bevelSize: 0.25,
    bevelThickness: 0.25,
    bevelSegments: 2,
  })
  const slab = new T.Mesh(side, new T.MeshStandardMaterial({ color: colors.side, roughness: 0.6 }))
  slab.position.z = -2.1
  group.add(slab)
  const map = texture(2048, 2048, (c) => {
    c.scale(2048 / width, 2048 / depth)
    c.fillStyle = colors.bed
    c.fillRect(0, 0, width, depth)
    c.lineWidth = 0.42
    c.strokeStyle = colors.major
    c.strokeRect(0, 0, width, depth)
    if (grid) {
      c.save()
      c.translate(0, depth)
      c.scale(1, -1)
      for (let i = 0; i < 2; i++) {
        const [w, h] = i ? [depth, width] : [width, depth]
        for (let n = 0; n <= w; n += 5) {
          const major = n % 50 === 0
          if (n % 10 === 0) {
            c.beginPath()
            c.strokeStyle = major ? colors.major : colors.grid
            c.lineWidth = major ? 0.29 : 0.18
            c.moveTo(n, 0)
            c.lineTo(n, h)
            c.stroke()
          }
          c.beginPath()
          c.strokeStyle = colors.label
          c.lineWidth = 0.24
          const tick = major ? 2.4 : n % 10 === 0 ? 1.5 : 0.75
          c.moveTo(n, 0)
          c.lineTo(n, tick)
          c.moveTo(n, h)
          c.lineTo(n, h - tick)
          c.stroke()
          if (major && n > 0 && n < w - 5) {
            c.save()
            c.translate(n, 3.5)
            c.scale(1, -1)
            if (i) c.scale(1, -1)
            c.fillStyle = colors.label
            c.font = '600 3.6px Arial'
            c.textAlign = 'center'
            c.fillText(String(n), 0, 0)
            c.restore()
          }
        }
        c.transform(0, 1, 1, 0, 0, 0)
      }
      c.restore()
    }
    c.save()
    c.translate(6, depth - 6)
    c.fillStyle = colors.label
    c.font = 'bold 6px Arial'
    c.fillText('ZPLANE', 0, 0)
    c.restore()
  })
  const face = new T.ShapeGeometry(shape)
  const attr = face.attributes.position
  const uv = face.attributes.uv
  for (let i = 0; i < attr.count; i++) uv.setXY(i, attr.getX(i) / width + 0.5, attr.getY(i) / depth + 0.5)
  const top = new T.Mesh(face, new T.MeshBasicMaterial({ map }))
  top.position.z = -0.09
  group.add(top)
  const shadow = texture(512, 512, (c) => {
    c.shadowColor = '#46557666'
    c.shadowBlur = 18
    c.fillStyle = '#52627a'
    c.fillRect(50, 50, 412, 412)
  })
  const below = new T.Mesh(
    new T.PlaneGeometry((width * 512) / 412, (depth * 512) / 412),
    new T.MeshBasicMaterial({ transparent: true, map: shadow, opacity: 0.38, depthWrite: false }),
  )
  below.position.z = -3.8
  group.add(below)
  return group
}

function studio(color: string, height: number, overhangs: boolean) {
  return new T.ShaderMaterial({
    uniforms: {
      tone: { value: new T.Color(color) },
      height: { value: height },
      danger: { value: overhangs },
    },
    side: T.DoubleSide,
    vertexShader: `
      varying vec3 N;
      varying vec3 W;
      varying vec3 local;
      varying float level;
      void main(){
        N=normalMatrix*normal;
        W=(vec4(N,0.)*viewMatrix).xyz;
        local=position;
        level=(modelMatrix*vec4(position,1.)).z;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
      }`,
    fragmentShader: `
      uniform vec3 tone;
      uniform float height;
      uniform bool danger;
      varying vec3 N;
      varying vec3 W;
      varying vec3 local;
      varying float level;
      void main(){
        vec3 n=normalize(N)*(gl_FrontFacing?1.:-1.);
        vec3 nw=normalize(W);
        vec3 light=normalize(vec3(-.58,.74,.43));
        float ndl=dot(n,light);
        float front=clamp(n.z,0.,1.);
        float rim=pow(1.-front,3.);
        float fill=max(0.,dot(n,normalize(vec3(1.,.25,-.22))));
        float shade=0.34+.86*max(ndl,0.)+.26*n.y+.21*fill+.09*front;
        vec3 col=tone*max(.09,shade);
        col+=vec3(.145,.19,.28)*pow(max(0.,dot(n,normalize(light+vec3(0.,0.,1.)))),12.);
        col+=vec3(.16,.2,.29)*pow(fill,6.)+.075*rim;
        col+=tone*.17*max(0.,nw.z);
        float interior=1.-smoothstep(-.72,-.16,dot(nw.xy,normalize(local.xy+0.001)));
        col*=1.-.83*interior*(1.-smoothstep(.86,1.0,local.z/height));
        col*=.47+.53*smoothstep(0.,height*.15,level);
        float grain=fract(sin(dot(gl_FragCoord.xy,vec2(12.9898,78.233)))*43758.5453);
        col*=.976+.048*grain;
        if(danger && nw.z<-.707 && level>.32)col=vec3(1.,.16,.035);
        gl_FragColor=vec4(col,1.);
        #include <colorspace_fragment>
      }`,
  })
}
function shadow(w: number, h: number) {
  const map = texture(256, 256, (c) => {
    c.scale(256, 256)
    const g = c.createRadialGradient(0.5, 0.5, 0, 0.5, 0.5, 0.5)
    for (const [t, a] of [
      [0, 0.66],
      [0.26, 0.48],
      [0.39, 0.3],
      [0.55, 0.14],
      [0.78, 0.04],
      [1, 0],
    ])
      g.addColorStop(t, 'rgba(28,40,85,' + a + ')')
    c.fillStyle = g
    c.fillRect(0, 0, 1, 1)
  })
  const s = new T.Mesh(
    new T.PlaneGeometry(w * 1.78, h * 1.78),
    new T.MeshBasicMaterial({ map, transparent: true, depthWrite: false }),
  )
  s.position.z = 0.012
  return s
}
// The plate's number and name, printed on the table in front of its bed.
function plateLabel(text: string, width: number, color: string) {
  const map = texture(1024, 96, (c) => {
    c.fillStyle = color
    c.font = '600 56px Arial'
    c.textBaseline = 'middle'
    c.fillText(text, 4, 50, 1016)
  })
  const w = Math.min(width, 120)
  const label = new T.Mesh(
    new T.PlaneGeometry(w, (w * 96) / 1024),
    new T.MeshBasicMaterial({ map, transparent: true, depthWrite: false }),
  )
  label.userData.own = true
  return label
}
function outline(w: number, d: number, color: string) {
  const g = 4,
    points = [
      [-w / 2 - g, -d / 2 - g],
      [w / 2 + g, -d / 2 - g],
      [w / 2 + g, d / 2 + g],
      [-w / 2 - g, d / 2 + g],
    ].map(([x, y]) => new T.Vector3(x, y, -3))
  const line = new T.LineLoop(
    new T.BufferGeometry().setFromPoints(points),
    new T.LineBasicMaterial({ color, transparent: true, opacity: 0.9 }),
  )
  line.userData.own = true
  return line
}
// Other plates share the bed model and the parts' meshes. Free only what was made for them.
function release(root: T.Object3D) {
  root.traverse((o) => {
    if (!(o instanceof T.Mesh || o instanceof T.Line) || o.userData.shared) return
    if (o.userData.own) o.geometry.dispose()
    for (const m of [o.material].flat()) {
      if (o.userData.own) m.map?.dispose()
      m.dispose()
    }
  })
  root.clear()
}
function discard(root: T.Object3D) {
  root.traverse((o) => {
    if (o instanceof T.Mesh || o instanceof T.Line) {
      o.geometry.dispose()
      for (const m of [o.material].flat()) {
        m.map?.dispose()
        m.dispose()
      }
    }
  })
  root.clear()
}
export class Workspace {
  private renderer = new T.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: false })
  private scene = new T.Scene()
  private camera = new T.OrthographicCamera(-1, 1, 1, -1, 1, 5000)
  private controls: OrbitControls
  private plate = new T.Group()
  private objects = new T.Group()
  private paths = new T.Group()
  // The active plate's bed, objects and toolpaths sit at its place in the workspace.
  private current = new T.Group()
  private others = new T.Group()
  private beds: T.Object3D[] = []
  private offset = new T.Vector3()
  private layout?: string
  private previewPaths?: ReturnType<typeof buildPaths>
  private colors = readSceneColors()
  private state?: SceneState
  private observer: ResizeObserver
  private drag?: { p: Part; object: T.Object3D; start: T.Vector3; tool: Tool; updated?: Part }
  private ray = new T.Raycaster()
  private down?: { x: number; y: number }
  private frame = 0
  private points: T.Vector3[] = []
  snapVertices = false
  resetMeasure() {
    this.points = []
    this.events.measured([])
    this.draw()
  }
  private measure(e: PointerEvent) {
    this.pointRay(e)
    const hit = this.ray.intersectObject(this.objects, true).find((i) => i.object.userData.part && i.face)
    if (!hit || !hit.face || !(hit.object instanceof T.Mesh)) return
    const point = hit.point.clone()
    if (this.snapVertices || e.shiftKey) {
      const pos = hit.object.geometry.getAttribute('position')
      let nearest = Infinity
      for (const i of [hit.face.a, hit.face.b, hit.face.c]) {
        const v = new T.Vector3().fromBufferAttribute(pos, i).applyMatrix4(hit.object.matrixWorld)
        const distance = v.distanceToSquared(hit.point)
        if (distance < nearest) {
          nearest = distance
          point.copy(v)
        }
      }
    }
    this.points = this.points.length === 1 ? [...this.points, point] : [point]
    this.draw()
  }

  // Capture a consistent oblique view of the plate, independent of the current
  // orbit or toolpath layer. Redraw immediately so the user's view never moves.
  thumbnail() {
    if (!this.state) return ''
    const target = document.createElement('canvas')
    target.width = 456
    target.height = 240
    const ctx = target.getContext('2d')!
    const camera = this.camera.clone()
    const [w, d] = this.state.project.settings.bed
    const z = Math.max(
      0,
      ...this.state.project.parts.filter((p) => !p.hidden).map((p) => placement(p).size[2]),
    )
    const center = new T.Vector3(0, 0, z * 0.32).add(this.offset)
    camera.position.set(0.6, -1, 0.68).normalize().multiplyScalar(2500).add(center)
    camera.lookAt(center)
    const span = Math.max(w, d, z * 1.3) * 0.64
    Object.assign(camera, { zoom: 1, left: -span * 1.9, right: span * 1.9, top: span, bottom: -span })
    camera.updateProjectionMatrix()
    const hidden: T.Object3D[] = []
    this.objects.traverse((o) => {
      if (o instanceof T.Box3Helper && o.visible) {
        o.visible = false
        hidden.push(o)
      }
    })
    const { visible } = this.plate,
      others = this.others.visible
    try {
      this.others.visible = false
      this.objects.visible = true
      this.plate.visible = true
      this.paths.visible = false
      this.renderer.render(this.scene, camera)
      ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--stage').trim()
      ctx.fillRect(0, 0, 456, 240)
      ctx.drawImage(this.renderer.domElement, 0, 0, 456, 240)
      return target.toDataURL('image/webp', 0.86)
    } finally {
      this.objects.visible = !this.state.preview
      this.plate.visible = visible
      this.others.visible = others
      this.paths.visible = true
      hidden.forEach((o) => (o.visible = true))
      this.draw()
    }
  }
  private cubeFaces: { points: number[][]; view: View }[] = []
  private disposers: (() => void)[] = []
  constructor(
    private host: HTMLDivElement,
    private cube: HTMLCanvasElement,
    private axes: HTMLCanvasElement,
    private events: Events,
  ) {
    this.camera.up.set(0, 0, 1)
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
    const canvas = this.renderer.domElement
    host.append(canvas)
    const listen = (event: string, fn: EventListener, capture = false) => {
      canvas.addEventListener(event, fn, capture)
      this.disposers.push(() => canvas.removeEventListener(event, fn, capture))
    }
    listen('pointerdown', (e) => this.start(e as PointerEvent), true)
    listen('pointermove', (e) => this.move(e as PointerEvent), true)
    listen('pointerup', (e) => this.end(e as PointerEvent), true)
    listen('pointercancel', () => this.resetDrag(), true)
    listen('dblclick', (e) => {
      if (this.state?.tool === 'measure') return
      const id = this.pick(e as MouseEvent)?.userData.part
      if (id || this.state?.preview) this.focus(id)
      else this.view('home')
    })
    listen('contextmenu', (e) => {
      e.preventDefault()
      const evt = e as MouseEvent,
        m = this.pick(evt)
      if (m && this.down && Math.hypot(this.down.x - evt.clientX, this.down.y - evt.clientY) < 4)
        this.events.inspect(m.userData.part, evt.clientX, evt.clientY)
    })
    this.controls = new OrbitControls(this.camera, canvas)
    this.controls.minZoom = 0.18
    this.controls.maxZoom = 16
    this.controls.screenSpacePanning = true
    this.controls.mouseButtons.MIDDLE = T.MOUSE.PAN
    this.controls.zoomToCursor = true
    this.controls.addEventListener('change', this.draw)
    this.current.add(this.objects, this.plate, this.paths)
    this.scene.add(this.current, this.others, new T.HemisphereLight(0xffffff, 0x8895b6, 1.6))
    this.observer = new ResizeObserver(() => this.resize())
    this.observer.observe(host)
    this.resize()
    this.view('home')
    cube.onclick = (e) => {
      const r = cube.getBoundingClientRect(),
        x = ((e.clientX - r.left) * 100) / r.width,
        y = ((e.clientY - r.top) * 100) / r.height
      for (const { points, view } of this.cubeFaces) {
        let inside = false
        for (let i = 0, j = 3; i < 4; j = i++) {
          const [a, b] = points[i],
            [d, f] = points[j]
          if (b > y !== f > y && x < ((d - a) * (y - b)) / (f - b) + a) inside = !inside
        }
        if (inside) {
          this.view(view)
          return
        }
      }
      this.view('home')
    }
  }
  private resize() {
    const { clientWidth: w, clientHeight: h } = this.host
    if (!w || !h) return
    this.renderer.setSize(w, h)
    const bed = this.state?.project.settings.bed ?? [220, 220, 250]
    const size = Math.max(bed[0], bed[1])
    const ratio = Math.min(w / (size * (w < 600 ? 1.53 : 1.64)), h / (size * 1.12))
    Object.assign(this.camera, {
      left: -w / ratio / 2,
      right: w / ratio / 2,
      top: h / ratio / 2,
      bottom: -h / ratio / 2,
    })
    this.camera.updateProjectionMatrix()
    this.draw()
  }
  view(view: View) {
    const dir: Record<View, XYZ> = {
      home: [0.56, -1, 0.59],
      top: [0, -0.0001, 1],
      front: [0, -1, 0],
      right: [1, 0, 0],
      back: [0, 1, 0],
      left: [-1, 0, 0],
      bottom: [0, -0.0001, -1],
    }
    const height = this.state?.project.settings.bed[0] ?? 220
    this.controls.target.set(0, 0, view === 'home' ? height * 0.19 : height * 0.28).add(this.offset)
    this.camera.zoom = 1
    this.camera.position
      .set(...dir[view])
      .normalize()
      .multiplyScalar(1400)
      .add(this.controls.target)
    this.camera.updateProjectionMatrix()
    this.controls.update()
    this.draw()
  }
  focus(id = this.state?.selected) {
    if (this.state?.importedBounds && this.state.preview) {
      const [x, y, x2, y2] = this.state.importedBounds
      const [w, d] = this.state.project.settings.bed
      const top = this.state.preview.layers[this.state.layer - 1]?.z ?? 0
      const center = new T.Vector3((x + x2 - w) / 2, (y + y2 - d) / 2, top / 2).add(this.offset)
      this.camera.position.sub(this.controls.target).add(center)
      this.controls.target.copy(center)
      this.camera.zoom = T.MathUtils.clamp(
        (1.6 * Math.min(this.camera.right, this.camera.top)) / Math.hypot(x2 - x, y2 - y, top),
        this.controls.minZoom,
        16,
      )
      this.camera.updateProjectionMatrix()
      this.controls.update()
      this.draw()
      return
    }
    const parts = this.state?.project.parts.filter((q) => !q.hidden)
    const p = parts?.find((q) => q.id === id) ?? parts?.[0]
    if (!p) return
    const [x, y, z] = placement(p).size
    const center = new T.Vector3(
      p.x,
      p.y,
      this.state?.preview && this.state.solo ? this.state.preview.layers[this.state.layer - 1].z : z / 2,
    ).add(this.offset)
    this.camera.position.sub(this.controls.target).add(center)
    this.controls.target.copy(center)
    const diameter = Math.hypot(x, y, this.state?.preview && this.state.solo ? 0 : z)
    this.camera.zoom = T.MathUtils.clamp(
      (1.55 * Math.min(this.camera.right, this.camera.top)) / diameter,
      this.controls.minZoom,
      16,
    )
    this.camera.updateProjectionMatrix()
    this.controls.update()
    this.draw()
  }
  zoom(factor: number) {
    this.camera.zoom = T.MathUtils.clamp(
      factor === 0 ? 1 : this.camera.zoom * factor,
      this.controls.minZoom,
      16,
    )
    this.camera.updateProjectionMatrix()
    this.controls.update()
    this.draw()
  }

  update(s: SceneState) {
    const last = this.state,
      p = s.project
    if (this.points.length && (s.tool !== 'measure' || last?.project.parts !== p.parts)) this.resetMeasure()
    if (s.tool !== 'measure') this.snapVertices = false
    // A shortcut can switch tools mid-drag. Never carry a half-finished drag into the next tool.
    if (last && last.tool !== s.tool) this.resetDrag()
    this.state = s
    const bed = p.settings.bed
    const resized = last?.project.settings.bed !== bed
    const themeChanged = last && last.theme !== s.theme
    if (themeChanged) {
      this.colors = readSceneColors()
      this.objects.traverse((object) => {
        if (object instanceof T.Box3Helper && object.material instanceof T.LineBasicMaterial) {
          object.material.color.set(this.colors.accent)
        }
      })
    }
    if (resized || last?.grid !== s.grid || themeChanged) {
      discard(this.plate)
      this.plate.add(plate(bed, s.grid, this.colors))
      if (resized) {
        this.resize()
        this.view('home')
      }
    }
    if (
      resized ||
      last?.project.parts !== p.parts ||
      last?.project.color !== p.color ||
      last?.overhangs !== s.overhangs ||
      last?.tool !== s.tool ||
      last?.selected !== s.selected
    ) {
      discard(this.objects)
      for (const part of p.parts) {
        if (part.hidden) continue
        const {
          matrix,
          size: [w, h, z],
        } = placement(part)
        const group = new T.Group()
        const mesh = new T.Mesh(
          part.geometry,
          studio(outside(part, bed) ? '#e44f47' : p.color, Math.max(z, 0.1), s.overhangs),
        )
        mesh.userData.part = part.id
        mesh.matrixAutoUpdate = false
        mesh.matrix.copy(matrix)
        const sh = shadow(w, h)
        sh.position.set(part.x, part.y, 0.01)
        group.add(mesh, sh)
        if (s.selected === part.id && s.tool !== 'measure' && (s.tool !== 'select' || p.parts.length > 1)) {
          const box = new T.Box3().setFromCenterAndSize(
            new T.Vector3(part.x, part.y, z / 2 + 0.05),
            new T.Vector3(w + 2, h + 2, z + 0.1),
          )
          const helper = new T.Box3Helper(box, new T.Color(this.colors.accent))
          Object.assign(helper.material, { transparent: true, opacity: 0.62 })
          group.add(helper)
        }
        this.objects.add(group)
      }
    }
    this.objects.visible = !s.preview
    this.others.visible = !s.preview && !s.importedBounds
    this.layoutPlates(s, last)
    if (last?.preview !== s.preview || resized) {
      discard(this.paths)
      this.previewPaths = undefined
      if (s.preview) {
        this.previewPaths = buildPaths(s.preview, p.settings)
        if (!s.importedBounds)
          p.parts
            .filter((q) => !q.hidden)
            .forEach((q) => {
              const [w, h] = placement(q).size,
                sh = shadow(w, h)
              sh.position.set(q.x, q.y, 0.01)
              this.paths.add(sh)
            })
        this.paths.add(this.previewPaths.root)
      }
    }
    this.paths.children.forEach((o) => {
      if (o instanceof T.Mesh) o.visible = !s.solo
    })
    if (last?.importedBounds !== s.importedBounds) {
      this.view('home')
      if (s.importedBounds) this.focus()
    }
    if (this.previewPaths && (last?.color !== s.color || last?.preview !== s.preview || resized))
      this.previewPaths.colorize(s.color?.mode ?? 'feature', s.color?.low, s.color?.high)
    this.previewPaths?.update(s.layer, s.solo, s.paths, s.moves)
    this.draw()
  }
  // Every plate of the project laid out side by side. The active one is drawn by the
  // rest of this class, moved to its place. The others are copies to look at and click.
  private layoutPlates(s: SceneState, last?: SceneState) {
    const p = s.project,
      bed = p.settings.bed,
      list = platesOf(p),
      index = activeIndex(p)
    const [ox, oy] = plateOffset(index, list.length, bed)
    this.controls.minZoom = list.length > 1 ? 0.04 : 0.18
    if (this.offset.x !== ox || this.offset.y !== oy) {
      const shift = new T.Vector3(ox - this.offset.x, oy - this.offset.y, 0)
      this.offset.set(ox, oy, 0)
      this.current.position.copy(this.offset)
      // Follow a plate chosen off screen. One clicked in view stays where it is.
      const seen = this.offset.clone().project(this.camera)
      if (!last) this.view('home')
      else if (Math.abs(seen.x) > 0.8 || Math.abs(seen.y) > 0.8) {
        this.camera.position.add(shift)
        this.controls.target.add(shift)
        this.controls.update()
      }
    }
    const key = [list.length, index, s.grid, s.theme, p.color, s.overhangs, bed.join()].join()
    if (key === this.layout && last?.project.plates === p.plates && last?.project.settings.bed === bed) return
    this.layout = key
    release(this.others)
    this.beds = []
    if (list.length < 2) return
    const source = this.plate.children[0]
    list.forEach((plate, i) => {
      const group = new T.Group(),
        active = i === index
      const [x, y] = plateOffset(i, list.length, bed)
      group.position.set(x, y, 0)
      const label = plateLabel(
        plate.name ? `${i + 1}   ${plate.name}` : plateName(plate, i),
        bed[0],
        active ? this.colors.accent : this.colors.label,
      )
      const width = (label.geometry as T.PlaneGeometry).parameters.width
      label.position.set(-bed[0] / 2 + width / 2, -bed[1] / 2 - 9, -2)
      group.add(label)
      if (active) group.add(outline(bed[0], bed[1], this.colors.accent))
      else {
        const copy = source.clone()
        copy.traverse((o) => (o.userData.shared = true))
        this.beds.push(copy)
        group.add(copy)
        for (const part of plate.parts) {
          if (part.hidden) continue
          const {
            matrix,
            size: [w, h, z],
          } = placement(part)
          const mesh = new T.Mesh(
            part.geometry,
            studio(outside(part, bed) ? '#e44f47' : p.color, Math.max(z, 0.1), s.overhangs),
          )
          mesh.userData.part = part.id
          mesh.matrixAutoUpdate = false
          mesh.matrix.copy(matrix)
          const sh = shadow(w, h)
          sh.userData.own = true
          sh.position.set(part.x, part.y, 0.01)
          group.add(mesh, sh)
        }
      }
      group.traverse((o) => (o.userData.plate = i))
      this.others.add(group)
    })
  }
  // The plate under the pointer, other than the active one, and the object clicked on it.
  private pickPlate(e: MouseEvent) {
    if (!this.state || this.state.preview || !this.others.visible || !this.others.children.length) return
    this.pointRay(e)
    const index = activeIndex(this.state.project)
    const hit = this.ray
      .intersectObject(this.others, true)
      .find((i) => i.object.userData.plate !== undefined && i.object.userData.plate !== index)
    return (
      hit && {
        index: hit.object.userData.plate as number,
        id: hit.object.userData.part as string | undefined,
      }
    )
  }
  private pointRay(e: MouseEvent) {
    const r = this.host.getBoundingClientRect()
    this.ray.setFromCamera(
      new T.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2),
      this.camera,
    )
  }
  private pick(e: MouseEvent) {
    this.pointRay(e)
    if (this.state?.preview) return
    return this.ray.intersectObject(this.objects, true).find((i) => i.object.userData.part)?.object
  }
  private start(e: PointerEvent) {
    this.down = { x: e.clientX, y: e.clientY }
    if (this.state?.tool === 'measure') return
    if (e.button !== 0 || e.shiftKey || e.ctrlKey || this.drag) return
    const m = this.pick(e)
    if (!m) return
    const p = this.state!.project.parts.find((q) => q.id === m.userData.part)!
    const tool = this.state!.tool
    if (tool === 'face') return
    if (tool === 'select') {
      this.events.select(p.id)
      return
    }
    const start = new T.Vector3()
    if (tool === 'move' && !this.ray.ray.intersectPlane(new T.Plane(new T.Vector3(0, 0, 1)), start)) return
    this.renderer.domElement.setPointerCapture(e.pointerId)
    this.drag = { p, object: m.parent!, start, tool }
    this.controls.enabled = false
  }
  private move(e: PointerEvent) {
    const drag = this.drag
    if (!drag || !this.down) return
    const { p, object, tool } = drag
    if (tool === 'move') {
      this.pointRay(e)
      const end = this.ray.ray.intersectPlane(new T.Plane(new T.Vector3(0, 0, 1)), new T.Vector3())
      if (!end) return
      const diff = end.sub(drag.start)
      const dx = Math.round(diff.x * 10) / 10,
        dy = Math.round(diff.y * 10) / 10
      object.position.set(dx, dy, 0)
      drag.updated = { ...p, x: p.x + dx, y: p.y + dy }
    } else {
      const angle = tool === 'rotate' ? Math.round((e.clientX - this.down.x) * 0.65) : 0
      const factor =
        tool === 'scale' ? T.MathUtils.clamp(Math.exp((this.down.y - e.clientY) / 175), 0.05, 10) : 1
      object.rotation.z = (angle * Math.PI) / 180
      object.scale.setScalar(factor)
      const pivot = new T.Vector3(p.x, p.y, 0)
      object.position.copy(pivot).sub(pivot.applyQuaternion(object.quaternion).multiplyScalar(factor))
      drag.updated = {
        ...p,
        rotation: [p.rotation[0], p.rotation[1], (p.rotation[2] + angle) % 360],
        scale: p.scale.map((n) => n * factor) as XYZ,
      }
    }
    this.draw()
  }
  private end(e: PointerEvent) {
    if (this.state?.tool === 'measure') {
      if (e.button === 0 && this.down && Math.hypot(this.down.x - e.clientX, this.down.y - e.clientY) < 4)
        this.measure(e)
      return
    }
    if (
      this.state?.tool === 'face' &&
      e.button === 0 &&
      this.down &&
      Math.hypot(this.down.x - e.clientX, this.down.y - e.clientY) < 4
    ) {
      this.pointRay(e)
      const hit = this.ray.intersectObject(this.objects, true).find((i) => i.object.userData.part && i.face)
      const part = this.state.project.parts.find((p) => p.id === hit?.object.userData.part)
      if (part && hit?.face) this.events.moved(layOnFace(part, hit.face.normal))
      return
    }
    const d = this.drag
    if (d?.updated && d.tool === 'move' && this.state) {
      // Dropped on another plate: it moves there, at the spot it was dropped.
      const { project } = this.state,
        list = platesOf(project),
        bed = project.settings.bed
      const x = this.offset.x + d.updated.x,
        y = this.offset.y + d.updated.y
      const to = plateAt(x, y, list.length, bed)
      if (to >= 0 && to !== activeIndex(project)) {
        const [tx, ty] = plateOffset(to, list.length, bed)
        // Kept on the bed when it fits, so a drop near an edge needs no second move.
        const [w, h] = placement(d.updated).size
        const keep = (v: number, size: number, room: number) =>
          Math.round((size < room ? T.MathUtils.clamp(v, (size - room) / 2, (room - size) / 2) : v) * 10) / 10
        const part = { ...d.updated, x: keep(x - tx, w, bed[0]), y: keep(y - ty, h, bed[1]) }
        this.resetDrag()
        this.events.transfer(part, to)
        return
      }
    }
    if (d?.updated) this.events.moved(d.updated)
    else if (d) this.events.select(d.p.id)
    if (
      !d &&
      e.button === 0 &&
      this.down &&
      Math.hypot(this.down.x - e.clientX, this.down.y - e.clientY) < 3 &&
      !this.pick(e)
    ) {
      const other = this.pickPlate(e)
      if (other) this.events.plate(other.index, other.id)
      else this.events.select()
    }
    this.resetDrag()
  }
  private resetDrag() {
    this.controls.enabled = true
    this.drag?.object.position.set(0, 0, 0)
    this.drag?.object.rotation.set(0, 0, 0)
    this.drag?.object.scale.setScalar(1)
    this.drag = undefined
    this.draw()
  }
  private draw = () => {
    if (!this.frame) this.frame = requestAnimationFrame(this.render)
  }
  private render = () => {
    this.frame = 0
    this.plate.visible = this.camera.position.z >= 0
    for (const bed of this.beds) bed.visible = this.plate.visible
    this.renderer.render(this.scene, this.camera)
    this.events.zoom(Math.round(this.camera.zoom * 100))
    this.drawCompass()
    if (this.points.length) {
      const w = this.host.clientWidth,
        h = this.host.clientHeight
      this.events.measured(
        this.points.map((point) => {
          const projected = point.clone().project(this.camera)
          return {
            position: point.toArray() as XYZ,
            x: ((1 + projected.x) * w) / 2,
            y: ((1 - projected.y) * h) / 2,
          }
        }),
      )
    }
  }
  private drawCompass() {
    const rot = this.camera.quaternion.clone().invert()
    const x = new T.Vector3(1, 0, 0).applyQuaternion(rot),
      y = new T.Vector3(0, 1, 0).applyQuaternion(rot),
      z = new T.Vector3(0, 0, 1).applyQuaternion(rot)
    const ctx = (el: HTMLCanvasElement) => {
      const c = el.getContext('2d')!
      c.setTransform(el.width / 100, 0, 0, el.width / 100, 0, 0)
      c.clearRect(0, 0, 100, 100)
      return c
    }
    const a = ctx(this.axes)
    a.lineWidth = 2.65
    a.lineCap = 'round'
    a.textAlign = 'center'
    a.textBaseline = 'middle'
    a.font = 'bold 15px Arial'
    for (const [v, color, label] of [
      [x, '#ec5260', 'X'],
      [y, '#19ae7a', 'Y'],
      [z, '#3475fa', 'Z'],
    ] as const) {
      a.fillStyle = a.strokeStyle = color
      a.beginPath()
      a.moveTo(47, 58)
      a.lineTo(47 + v.x * 34, 58 - v.y * 34)
      a.stroke()
      a.beginPath()
      a.arc(47 + v.x * 34, 58 - v.y * 34, 3.6, 0, Math.PI * 2)
      a.fill()
      a.fillText(label, 47 + v.x * 47, 58 - v.y * 47)
    }
    a.fillStyle = '#8793a6'
    a.beginPath()
    a.arc(47, 58, 4.5, 0, Math.PI * 2)
    a.fill()
    const c = ctx(this.cube)
    c.lineJoin = 'round'
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.font = 'bold 10px Arial'
    this.cubeFaces = []
    const face = (normal: T.Vector3, right: T.Vector3, up: T.Vector3, label: View, color: string) => {
      if (normal.z < 0.001) return
      const coords = ([i, j]: number[]) => [
        50 + 25 * (normal.x + i * right.x + j * up.x),
        50 - 25 * (normal.y + i * right.y + j * up.y),
      ]
      const points = [
        [-1, 1],
        [1, 1],
        [1, -1],
        [-1, -1],
      ].map(coords)
      this.cubeFaces.push({ points, view: label })
      c.beginPath()
      points.forEach(([x, y]) => c.lineTo(x, y))
      c.closePath()
      c.fillStyle = color
      c.fill()
      c.strokeStyle = this.colors.cubeEdge
      c.lineWidth = 1.3
      c.stroke()
      c.save()
      c.transform(right.x, -right.y, -up.x, up.y, 50 + 25 * normal.x, 50 - 25 * normal.y)
      c.fillStyle = this.colors.cubeLabel
      c.fillText(label.toUpperCase(), 0, 0, 43)
      c.restore()
    }
    const neg = (v: T.Vector3) => v.clone().negate()
    face(z, x, y, 'top', this.colors.cubeTop)
    face(neg(z), x, neg(y), 'bottom', this.colors.cubeSide)
    face(neg(y), x, z, 'front', this.colors.cubeFront)
    face(y, neg(x), z, 'back', this.colors.cubeFront)
    face(x, y, z, 'right', this.colors.cubeSide)
    face(neg(x), neg(y), z, 'left', this.colors.cubeSide)
  }
  dispose() {
    this.observer.disconnect()
    this.controls.dispose()
    cancelAnimationFrame(this.frame)
    this.disposers.forEach((fn) => fn())
    discard(this.scene)
    this.renderer.dispose()
    this.renderer.domElement.remove()
  }
}
