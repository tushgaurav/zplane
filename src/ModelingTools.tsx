import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  Box,
  ChevronDown,
  Circle,
  CircleDot,
  Cone,
  Cylinder,
  FlipHorizontal2,
  Plus,
  Shrink,
  SquaresIntersect,
  SquaresSubtract,
  SquaresUnite,
  Torus,
  Type,
  type LucideIcon,
} from 'lucide-react'
import * as T from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { Dialog, Num, Row, Switch } from './controls'
import { canReplace, Issue, useEditor } from './MeshTools'
import { fmt, newPart, partId, placement, triangles, type Part, type Project } from './project'
import { prepareMesh } from './io/mesh'
import { booleanPart, localPoints, mirrorPart } from './geometry/editParts'
import type { EditRequest } from './geometry/edit'
import type { BooleanOp } from './geometry/editSolid'
import {
  buildShape,
  shapeDefaults,
  shapeFields,
  shapeKinds,
  shapeProblem,
  type ShapeKind,
} from './geometry/shapes'
import './meshTools.css'
import './modelingTools.css'

// Tools menu entries that act on the selected object.
export const modelingActions: [string, LucideIcon, string][] = [
  ['Boolean', SquaresUnite, ''],
  ['Mirror', FlipHorizontal2, ''],
  ['Simplify', Shrink, ''],
]

type Layer = { points: Float32Array; ghost?: boolean }

function soup(points: Float32Array) {
  const geometry = new T.BufferGeometry()
  geometry.setAttribute('position', new T.BufferAttribute(points, 3))
  geometry.computeVertexNormals()
  return geometry
}

// A small orbitable stage. Solid layers use the action color and ghost layers show
// the other input of an operation. The camera refits whenever the layers change.
function Stage({
  layers,
  children,
  label,
  compact,
}: {
  layers: Layer[]
  children?: ReactNode
  label: string
  compact?: boolean
}) {
  const host = useRef<HTMLDivElement>(null)
  const show = useRef<(layers: Layer[]) => void>(() => {})
  useEffect(() => {
    const root = host.current!
    const style = getComputedStyle(root)
    const token = (name: string) => new T.Color(style.getPropertyValue('--' + name).trim())
    const renderer = new T.WebGLRenderer({ antialias: true, alpha: true })
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
    root.append(renderer.domElement)
    const scene = new T.Scene(),
      camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.01, 1e5)
    camera.up.set(0, 0, 1)
    scene.add(new T.HemisphereLight(0xffffff, token('muted'), 1.6))
    const sun = new T.DirectionalLight(0xffffff, 1.6)
    sun.position.set(-0.6, -0.8, 1.4)
    scene.add(sun)
    const solid = new T.MeshLambertMaterial({ color: token('action'), side: T.DoubleSide })
    const ghost = new T.MeshLambertMaterial({
      color: token('muted'),
      transparent: true,
      opacity: 0.32,
      depthWrite: false,
    })
    const grid = new T.GridHelper(1, 10, token('line'), token('line'))
    grid.rotation.x = Math.PI / 2
    scene.add(grid)
    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enablePan = false
    controls.enableZoom = false
    let meshes: T.Mesh[] = [],
      extent = 1
    const render = () => renderer.render(scene, camera)
    const frame = () => {
      const w = root.clientWidth,
        h = root.clientHeight
      if (!w || !h) return
      renderer.setSize(w, h, false)
      camera.top = extent * Math.max(1, h / w)
      camera.bottom = -camera.top
      camera.right = extent * Math.max(1, w / h)
      camera.left = -camera.right
      camera.updateProjectionMatrix()
      render()
    }
    show.current = (layers) => {
      for (const m of meshes) {
        scene.remove(m)
        m.geometry.dispose()
      }
      meshes = layers.map((l) => {
        const mesh = new T.Mesh(soup(l.points), l.ghost ? ghost : solid)
        mesh.renderOrder = l.ghost ? 1 : 0
        scene.add(mesh)
        return mesh
      })
      const box = new T.Box3()
      for (const m of meshes) box.expandByObject(m)
      if (box.isEmpty()) box.set(new T.Vector3(-10, -10, 0), new T.Vector3(10, 10, 10))
      const size = box.getSize(new T.Vector3()),
        center = box.getCenter(new T.Vector3())
      const span = Math.max(size.x, size.y, size.z)
      extent = size.length() * 0.56
      const turn = camera.position.clone().sub(controls.target)
      controls.target.copy(center)
      camera.position
        .copy(center)
        .add(
          turn.lengthSq() ? turn.setLength(span * 4) : new T.Vector3(0.52, -2, 0.97).multiplyScalar(span * 2),
        )
      camera.far = span * 12
      grid.scale.setScalar(Math.max(size.x, size.y) * 1.5)
      grid.position.set(center.x, center.y, box.min.z)
      controls.update()
      frame()
    }
    controls.addEventListener('change', render)
    const resize = new ResizeObserver(frame)
    resize.observe(root)
    return () => {
      resize.disconnect()
      controls.dispose()
      for (const m of meshes) m.geometry.dispose()
      grid.dispose()
      solid.dispose()
      ghost.dispose()
      renderer.dispose()
      renderer.forceContextLoss()
      renderer.domElement.remove()
    }
  }, [])
  useEffect(() => show.current(layers), [layers])
  return (
    <div className={'edit-stage' + (compact ? ' compact' : '')} ref={host} aria-label={label}>
      {children}
      <small className="edit-orbit">Drag to orbit</small>
    </div>
  )
}

const sizeText = (points?: Float32Array) => {
  if (!points) return ''
  const size = new T.Box3().setFromArray(points).getSize(new T.Vector3())
  return (
    size
      .toArray()
      .map((n) => fmt(n, 1))
      .join(' × ') + ' mm'
  )
}

function Choices<V extends string>({
  label,
  value,
  options,
  onChange,
  icons,
}: {
  label: string
  value: V
  options: readonly V[]
  onChange: (v: V) => void
  icons?: Partial<Record<V, LucideIcon>>
}) {
  return (
    <div role="group" aria-label={label} className="edit-options shape-options">
      {options.map((choice) => {
        const Icon: LucideIcon | undefined = icons?.[choice]
        return (
          <button key={choice} aria-pressed={choice === value} onClick={() => onChange(choice)}>
            {Icon && <Icon />}
            {choice}
          </button>
        )
      })}
    </div>
  )
}

const shapeIcons: Record<ShapeKind, LucideIcon> = {
  Box,
  Cylinder,
  Sphere: Circle,
  Cone,
  Torus,
  Tube: CircleDot,
}

export function AddShape({ add, close }: { add: (parts: Part[]) => void; close: () => void }) {
  const [kind, setKind] = useState<ShapeKind>('Box')
  const [values, setValues] = useState(() => Object.fromEntries(shapeKinds.map((k) => [k, shapeDefaults(k)])))
  const params = values[kind]
  const problem = shapeProblem(kind, params)
  const points = useMemo(() => (problem ? undefined : buildShape(kind, params)), [kind, params, problem])
  const layers = useMemo(() => (points ? [{ points: points.slice() }] : []), [points])
  return (
    <Dialog title="Add Shape" close={close}>
      <div className="edit-panel">
        <Choices label="Shape" value={kind} options={shapeKinds} onChange={setKind} icons={shapeIcons} />
        <Stage layers={layers} label="Shape Preview">
          <small className="edit-upper">{sizeText(points)}</small>
        </Stage>
        {shapeFields[kind].map((f) => (
          <Row key={kind + f.key} label={f.label}>
            <Num
              label={f.label}
              min={f.min}
              max={f.max}
              step={0.5}
              decimals={1}
              unit="mm"
              value={params[f.key]}
              onChange={(n) => setValues({ ...values, [kind]: { ...params, [f.key]: n } })}
            />
          </Row>
        ))}
        <Issue text={problem} />
        <button
          className="primary"
          disabled={!points}
          onClick={() => points && add([newPart(kind, prepareMesh(points))])}
        >
          <Plus />
          Add {kind}
        </button>
      </div>
    </Dialog>
  )
}

// Run a worker job a moment after the inputs settle, so typing doesn't queue work.
// A result only counts for the inputs it was computed from, so a slow earlier job
// can never be shown or applied after the inputs change.
function useJob(inputs: unknown[], request?: () => EditRequest) {
  const key = JSON.stringify(inputs)
  const [result, setResult] = useState<{ key: string; points: Float32Array }>()
  const { run, error, working } = useEditor()
  useEffect(() => {
    if (!request) return
    const timer = setTimeout(() => run(request, (r) => setResult({ key, points: r.meshes[0] })), 220)
    return () => clearTimeout(timer)
  }, [key])
  return { points: result?.key === key ? result.points : undefined, error, working }
}

export function AddText({ add, close }: { add: (parts: Part[]) => void; close: () => void }) {
  const [text, setText] = useState('Zplane')
  const [size, setSize] = useState(10)
  const [depth, setDepth] = useState(2)
  const value = text.trim()
  const { points, error, working } = useJob(
    [value, size, depth],
    value ? () => ({ kind: 'text', text: value, size, depth }) : undefined,
  )
  const layers = useMemo(() => (points ? [{ points: points.slice() }] : []), [points])
  const ready = points && value && !working && !error
  return (
    <Dialog title="Add 3D Text" close={close}>
      <div className="edit-panel">
        <input
          className="text-field"
          aria-label="Text"
          value={text}
          maxLength={200}
          autoFocus
          onFocus={(e) => e.target.select()}
          onChange={(e) => setText(e.target.value)}
        />
        <Stage layers={layers} label="Text Preview">
          <small className="edit-upper">{working ? 'Building letters…' : sizeText(points)}</small>
        </Stage>
        <Row label="Letter height">
          <Num
            label="Letter height"
            min={0.5}
            max={500}
            step={0.5}
            decimals={1}
            unit="mm"
            value={size}
            onChange={setSize}
          />
        </Row>
        <Row label="Depth">
          <Num
            label="Depth"
            min={0.2}
            max={500}
            step={0.2}
            decimals={1}
            unit="mm"
            value={depth}
            onChange={setDepth}
          />
        </Row>
        <p>Letter height is the height of a capital letter. The text lies flat and reads from above.</p>
        <Issue text={value ? error : 'Type at least one letter or number.'} />
        <button
          className="primary"
          disabled={!ready}
          onClick={() =>
            points && add([newPart(`Text · ${value.slice(0, 60)}`, prepareMesh(points.slice()))])
          }
        >
          <Type />
          Add Text
        </button>
      </div>
    </Dialog>
  )
}

type EditProps = {
  project: Project
  part: Part
  apply: (parts: Part[], remove?: string[]) => void
  close: () => void
}

const ops = ['Union', 'Subtract', 'Intersect'] as const
const opIcons = { Union: SquaresUnite, Subtract: SquaresSubtract, Intersect: SquaresIntersect }

// The tool object is read in plate coordinates. Parts always rest on the bed, so the
// dialog lifts the tool and can move it over the target for this operation only.
function toolPoints(target: Part, tool: Part, base: number, center: boolean) {
  const points = triangles([tool])
  const dx = center ? target.x - tool.x : 0,
    dy = center ? target.y - tool.y : 0
  for (let i = 0; i < points.length; i += 3) {
    points[i] += dx
    points[i + 1] += dy
    points[i + 2] += base
  }
  return points
}

export function BooleanTool(props: EditProps) {
  const { project, part, apply, close } = props
  const others = project.parts.filter((q) => q.id !== part.id && !q.hidden)
  const [toolId, setToolId] = useState(others.at(-1)?.id ?? '')
  const tool = others.find((q) => q.id === toolId)
  const [op, setOp] = useState<BooleanOp>('Subtract')
  const top = placement(part).size[2]
  // A tool shorter than the target would vanish inside its underside, so start it halfway into the top.
  const rest = (q?: Part) => {
    const height = q ? placement(q).size[2] : top
    return height < top ? Number((top - height / 2).toFixed(2)) : 0
  }
  const [base, setBase] = useState(() => rest(tool))
  const [keep, setKeep] = useState(false)
  const overlapping = (q?: Part) => {
    if (!q) return false
    const [w, d] = placement(part).size,
      [tw, td] = placement(q).size
    return Math.abs(part.x - q.x) < (w + tw) / 2 && Math.abs(part.y - q.y) < (d + td) / 2
  }
  const [center, setCenter] = useState(!overlapping(tool))
  const toolHeight = tool ? placement(tool).size[2] : 0
  // Objects are immutable, so a new identity means the geometry or placement changed.
  const version = useMemo(partId, [part, tool])
  const {
    points: result,
    error,
    working,
  } = useJob(
    [version, op, base, center],
    tool &&
      (() => ({
        kind: 'boolean',
        points: triangles([part]),
        tool: toolPoints(part, tool, base, center),
        op,
        names: [part.name, tool.name],
      })),
  )
  const layers = useMemo(
    () =>
      result
        ? [
            { points: result.slice() },
            ...(keep && tool ? [{ points: toolPoints(part, tool, base, center), ghost: true }] : []),
          ]
        : tool
          ? [{ points: triangles([part]) }, { points: toolPoints(part, tool, base, center), ghost: true }]
          : [],
    [result, tool, base, center, keep, part],
  )
  const [limit, setLimit] = useState('')
  const accept = () => {
    if (!result || !tool) return
    const parts = [booleanPart(part, result.slice())]
    try {
      canReplace(props, parts)
      apply(parts, keep ? [] : [tool.id])
    } catch (e) {
      setLimit(e instanceof Error ? e.message : 'Could not combine these objects.')
    }
  }
  if (!tool)
    return (
      <Dialog title="Boolean" close={close}>
        <div className="edit-panel">
          <Issue text="Add another object to the plate to combine with this one, for example with Add Shape or Add 3D Text." />
          <button className="secondary full" onClick={close}>
            Close
          </button>
        </div>
      </Dialog>
    )
  return (
    <Dialog title="Boolean" close={close}>
      <div className="edit-panel">
        <Choices label="Operation" value={op} options={ops} onChange={setOp} icons={opIcons} />
        <Stage layers={layers} label="Boolean Preview" compact>
          <small className="edit-upper">{working ? 'Combining…' : sizeText(result)}</small>
        </Stage>
        <Row label="Tool object">
          <div className="select tool-select">
            <span>{tool.name}</span>
            <ChevronDown />
            <select
              aria-label="Tool Object"
              value={tool.id}
              onChange={(e) => {
                const next = others.find((q) => q.id === e.target.value)
                setToolId(e.target.value)
                setCenter(!overlapping(next))
                setBase(rest(next))
              }}
            >
              {others.map((q) => (
                <option key={q.id} value={q.id}>
                  {q.name}
                </option>
              ))}
            </select>
          </div>
        </Row>
        <Row label="Tool base height">
          <Num
            label="Tool base height"
            min={-Math.ceil(toolHeight)}
            max={1000}
            step={0.2}
            decimals={2}
            unit="mm"
            value={base}
            onChange={setBase}
          />
        </Row>
        <div role="group" aria-label="Tool Height" className="edit-options">
          <button aria-pressed={base === 0} onClick={() => setBase(0)}>
            On Bed
          </button>
          <button
            aria-pressed={Math.abs(base - (top - toolHeight / 2)) < 1e-6}
            onClick={() => setBase(Number((top - toolHeight / 2).toFixed(2)))}
          >
            Halfway Into Top
          </button>
        </div>
        <Row label="Center on target">
          <Switch label="Center on Target" value={center} onChange={setCenter} />
        </Row>
        <Row label="Keep tool object">
          <Switch label="Keep Tool Object" value={keep} onChange={setKeep} />
        </Row>
        <p>
          {op === 'Union'
            ? 'Merges the tool into the selected object.'
            : op === 'Subtract'
              ? 'Cuts the tool’s shape out of the selected object.'
              : 'Keeps only the space both objects fill.'}{' '}
          Height and centering apply only to this operation.
        </p>
        <Issue text={error || limit} />
        <button className="primary" disabled={!result || working} onClick={accept}>
          {(() => {
            const Icon = opIcons[op]
            return <Icon />
          })()}
          Apply {op}
        </button>
      </div>
    </Dialog>
  )
}

const axes = ['X', 'Y', 'Z'] as const

export function Mirror({ part, apply, close }: EditProps) {
  const [axis, setAxis] = useState<(typeof axes)[number]>('X')
  const mirrored = useMemo(() => mirrorPart(part, axes.indexOf(axis) as 0 | 1 | 2), [part, axis])
  const layers = useMemo(
    () => [
      { points: triangles([part]), ghost: true },
      { points: triangles([{ ...mirrored, x: part.x, y: part.y }]) },
    ],
    [mirrored, part],
  )
  const rotated = part.rotation.some((a) => a % 360 !== 0)
  return (
    <Dialog title="Mirror" close={close}>
      <div className="edit-panel">
        <Choices label="Mirror Axis" value={axis} options={axes} onChange={setAxis} />
        <Stage layers={layers} label="Mirror Preview" />
        <p>
          Flips the object across the {axis} axis through its center. Faces are rewound so the surface stays
          outward.
          {rotated && ' Rotation and scale are applied to the mesh, so they reset to 0° and 100%.'}
        </p>
        <button className="primary" onClick={() => apply([mirrored])}>
          <FlipHorizontal2 />
          Apply Mirror
        </button>
      </div>
    </Dialog>
  )
}

export function Simplify(props: EditProps) {
  const { part, apply, close } = props
  const before = (part.geometry.index ?? part.geometry.attributes.position).count / 3
  const [target, setTarget] = useState(Math.max(4, Math.round(before / 2)))
  const version = useMemo(partId, [part])
  const {
    points: result,
    error,
    working,
  } = useJob([version, target], () => ({
    kind: 'simplify',
    points: localPoints(part),
    target,
  }))
  const layers = useMemo(
    () => (result ? [{ points: result.slice() }] : [{ points: localPoints(part), ghost: true }]),
    [result, part],
  )
  const after = result ? result.length / 9 : undefined
  return (
    <Dialog title="Simplify" close={close}>
      <div className="edit-panel">
        <Stage layers={layers} label="Simplify Preview">
          <small className="edit-upper">
            {working ? 'Simplifying…' : after ? `${after.toLocaleString()} triangles` : ''}
          </small>
        </Stage>
        <Row label="Triangles now">
          <strong>{before.toLocaleString()}</strong>
        </Row>
        <Row label="Target triangles">
          <Num
            label="Target triangles"
            min={4}
            max={before}
            step={100}
            value={target}
            onChange={(n) => setTarget(Math.round(n))}
          />
        </Row>
        <div role="group" aria-label="Target Presets" className="edit-options">
          {[50, 25, 10].map((percent) => {
            const value = Math.max(4, Math.round((before * percent) / 100))
            return (
              <button key={percent} aria-pressed={target === value} onClick={() => setTarget(value)}>
                {percent}%
              </button>
            )
          })}
        </div>
        <Row label="After simplify">
          <strong>{after ? after.toLocaleString() : '—'}</strong>
        </Row>
        <p>
          Merges triangles on flat and gently curved areas while keeping the surface closed. Fine details
          smaller than the removed triangles may soften.
        </p>
        <Issue text={error} />
        <button
          className="primary"
          disabled={!result || working}
          onClick={() =>
            result && apply([{ ...part, sample: undefined, geometry: prepareMesh(result.slice()) }])
          }
        >
          <Shrink />
          Apply Simplify
        </button>
      </div>
    </Dialog>
  )
}

// Every dialog this module owns, keyed by the workspace dialog name.
export function ModelingDialogs({
  name,
  project,
  part,
  add,
  apply,
  close,
}: Omit<EditProps, 'part'> & { name: string; part?: Part; add: (parts: Part[]) => void }) {
  if (name === 'Add Shape') return <AddShape add={add} close={close} />
  if (name === 'Add 3D Text') return <AddText add={add} close={close} />
  if (!part) return null
  const props = { project, part, apply, close }
  if (name === 'Boolean') return <BooleanTool {...props} />
  if (name === 'Mirror') return <Mirror {...props} />
  if (name === 'Simplify') return <Simplify {...props} />
  return null
}
