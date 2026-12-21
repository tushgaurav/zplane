import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowDownUp,
  Check,
  CircleCheck,
  CircleAlert,
  LoaderCircle,
  Rotate3D,
  TriangleAlert,
} from 'lucide-react'
import { Mesh, Scene, OrthographicCamera, ShaderMaterial, WebGLRenderer, Color } from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { Dialog, Select } from './controls'
import { fmt, type Part, type Project } from './project'
import {
  checkInput,
  goals,
  rank,
  type Analysis,
  type CheckInput,
  type Goal,
  type Orientation,
} from './geometry/analysis'
import './analysis.css'

type Props = {
  project: Project
  part: Part
  apply: (part: Part) => void
  close: () => void
  orient?: () => void
}

function useAnalysis({ project, part }: Props, mode: CheckInput['mode']) {
  const [state, setState] = useState<{ result?: Analysis; error?: string }>({})
  useEffect(() => {
    setState({})
    const worker = new Worker(new URL('./geometry/analysis.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (e) => {
      setState(e.data)
      worker.terminate()
    }
    worker.onerror = () => {
      setState({ error: 'Unable to analyze this mesh. Try simplifying the model.' })
      worker.terminate()
    }
    try {
      worker.postMessage(checkInput(project, part, mode))
    } catch (error) {
      setState({ error: error instanceof Error ? error.message : 'Unable to read the model.' })
    }
    return () => worker.terminate()
  }, [part, project, mode])
  return state
}

function Progress({ error }: { error?: string }) {
  return error ? (
    <p role="alert">{error}</p>
  ) : (
    <p className="working" role="status">
      <LoaderCircle /> Checking geometry…
    </p>
  )
}

// Share the model geometry with the workspace. The worker returns the exact
// centering transform for each candidate so switching views is constant time.
function Preview({
  part,
  orientation,
  angle,
  color,
}: {
  part: Part
  orientation: Orientation
  angle: number
  color: string
}) {
  const host = useRef<HTMLDivElement>(null)
  const update = useRef<(orientation: Orientation, below: boolean) => void>(null)
  const [below, setBelow] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const el = host.current!
    let renderer: WebGLRenderer
    try {
      renderer = new WebGLRenderer({ alpha: true, antialias: true })
    } catch {
      setFailed(true)
      return
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    el.append(renderer.domElement)
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0.001, 100000)
    camera.up.set(0, 0, 1)
    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enableZoom = false
    controls.enablePan = false
    const material = new ShaderMaterial({
      uniforms: {
        tone: { value: new Color(color) },
        threshold: { value: -Math.cos((angle * Math.PI) / 180) },
      },
      vertexShader: `
        varying vec3 pos;
        void main(){
          pos=(modelMatrix*vec4(position,1.)).xyz;
          gl_Position=projectionMatrix*viewMatrix*vec4(pos,1.);
        }
      `,
      fragmentShader: `
        varying vec3 pos;
        uniform vec3 tone;
        uniform float threshold;
        void main(){
          vec3 face=normalize(cross(dFdx(pos),dFdy(pos)));
          vec3 n=mat3(viewMatrix)*face;
          float diffuse=.52+.65*dot(n,normalize(vec3(-.5,.8,.6)));
          vec3 base = pos.z < .0001 ? vec3(.025,.68,.4) : face.z < threshold-.00001 ? vec3(1.,.22,.035) : tone;
          vec3 rgb = base*max(.24,diffuse)+.13*pow(max(0.,n.z),8.);
          gl_FragColor=vec4(rgb,1.);
          #include <colorspace_fragment>
        }
      `,
    })
    const mesh = new Mesh(part.geometry, material)
    mesh.frustumCulled = false
    mesh.matrixAutoUpdate = false
    const scene = new Scene()
    scene.add(mesh)
    let radius = 1
    const draw = () => renderer.render(scene, camera)
    const resize = () => {
      const w = el.clientWidth,
        h = el.clientHeight
      if (!w || !h) return
      renderer.setSize(w, h, false)
      const ratio = radius / Math.min(w, h)
      camera.left = -w * ratio
      camera.right = w * ratio
      camera.bottom = -h * ratio
      camera.top = h * ratio
      camera.updateProjectionMatrix()
      draw()
    }
    const observer = new ResizeObserver(resize)
    observer.observe(el)
    controls.addEventListener('change', draw)
    update.current = (next, underside) => {
      const [w, d, h] = next.size
      radius = Math.hypot(w, d, h) * 0.51
      mesh.matrix.fromArray(next.matrix)
      mesh.matrixWorldNeedsUpdate = true
      controls.target.set(0, 0, h / 2)
      camera.position
        .set(0.56, -1, underside ? -0.95 : 0.65)
        .normalize()
        .multiplyScalar(radius * 3 + 1)
        .add(controls.target)
      controls.update()
      resize()
    }
    return () => {
      observer.disconnect()
      controls.dispose()
      material.dispose()
      renderer.dispose()
      renderer.forceContextLoss()
      renderer.domElement.remove()
      update.current = null
    }
  }, [part, angle, color])
  useEffect(() => update.current?.(orientation, below), [part, orientation, angle, color, below])
  return (
    <div className="analysis-preview">
      <div className="analysis-canvas" ref={host} aria-hidden="true" />
      {failed ? (
        <small>Preview unavailable</small>
      ) : (
        <button className="analysis-flip" onClick={() => setBelow(!below)}>
          <ArrowDownUp />
          {below ? 'View Top' : 'View Underside'}
        </button>
      )}
    </div>
  )
}

const area = (n: number) => (n > 0 && n < 0.1 ? '<0.1' : fmt(n))

function Legend() {
  return (
    <div className="analysis-key">
      <span>Bed contact</span>
      <span>Overhang</span>
    </div>
  )
}

function Metric({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="analysis-metric">
      <small>{label}</small>
      <strong>{children}</strong>
    </div>
  )
}

function Diagnostic({ title, issue, children }: { title: string; issue: boolean; children: ReactNode }) {
  return (
    <li>
      {issue ? (
        <TriangleAlert className="caution" aria-label="Review" />
      ) : (
        <CircleCheck aria-label="Passed" />
      )}
      <div>
        <strong>{title}</strong>
        <small>{children}</small>
      </div>
    </li>
  )
}

export function PrintCheck(props: Props) {
  const { part, project, close, orient } = props
  const { result, error } = useAnalysis(props, 'check')
  const o = result?.current,
    edges = result?.topology
  const angle = project.settings.supportAngle || 45
  const edgeIssues =
    edges && o
      ? [
          edges.boundary && edges.boundary + ' open',
          edges.nonManifold && edges.nonManifold + ' non-manifold',
          edges.flipped && edges.flipped + ' inconsistently wound',
        ]
          .filter(Boolean)
          .join(', ')
      : ''
  const small = o && o.contact < Math.max(1, o.size[0] * o.size[1] * 0.02)
  return (
    <Dialog title="Print Check" wide close={close}>
      {!o || !edges ? (
        <Progress error={error} />
      ) : (
        <div className="analysis">
          <div className="analysis-intro">
            <Preview part={part} orientation={o} angle={angle} color={project.color} />
            <div>
              <h3 title={part.name}>{part.name}</h3>
              <small>{o.size.map((n) => fmt(n)).join(' × ')} mm</small>
              <Metric label="Triangles">
                {(
                  (part.geometry.index?.count ?? part.geometry.attributes.position.count) / 3
                ).toLocaleString()}
              </Metric>
              <Metric label="Bed contact">{area(o.contact)} mm²</Metric>
              <Metric label="Overhang">{area(o.overhang)} mm²</Metric>
              <Legend />
            </div>
          </div>
          <ul className="analysis-checks">
            <Diagnostic title="Placement" issue={!o.fits || o.overlaps > 0}>
              {!o.fits
                ? 'Outside the build volume. Move, rotate or scale this object.'
                : o.overlaps
                  ? 'Object bounds overlap. Check placement or use Auto Arrange.'
                  : 'Fits the build volume and clears the other object bounds.'}
            </Diagnostic>
            <Diagnostic title="Mesh edges" issue={!!edgeIssues || o.volume <= 0}>
              {edgeIssues
                ? edgeIssues + ' edges. Check the original mesh before slicing.'
                : o.volume <= 0
                  ? 'Check for inverted faces or a mesh with no enclosed volume.'
                  : 'All edges have two adjacent triangles with consistent winding.'}
            </Diagnostic>
            <Diagnostic title="First layer" issue={!!small}>
              {small
                ? 'Little flat surface touches the bed. Try a flatter orientation or a brim.'
                : 'Flat contact covers ' +
                  fmt((100 * o.contact) / Math.max(1e-8, o.size[0] * o.size[1])) +
                  '% of the bounding footprint.'}
            </Diagnostic>
            <Diagnostic title="Overhangs" issue={o.overhang > 0}>
              {o.overhang > 0
                ? 'Downward faces slope less than ' +
                  angle +
                  '° from horizontal. ' +
                  (project.settings.supports
                    ? 'Inspect support coverage in Preview.'
                    : 'Review bridges, try another orientation or enable supports.')
                : 'No downward surfaces below ' + angle + '° above the bed.'}
            </Diagnostic>
          </ul>
          <p>
            Checks use exact vertex matches and flat contact. They cannot rule out self-intersections or
            predict adhesion.
          </p>
          <div className="analysis-actions">
            {orient && (
              <button className="secondary" onClick={orient}>
                <Rotate3D />
                Auto Orient
              </button>
            )}
            <button className="primary" onClick={close}>
              Done
            </button>
          </div>
        </div>
      )}
    </Dialog>
  )
}

export function AutoOrient(props: Props) {
  const { part, project, apply, close } = props
  const { result, error } = useAnalysis(props, 'orient')
  const [goal, setGoal] = useState<Goal>('Balanced')
  const [choice, setChoice] = useState<Orientation>()
  const [expanded, setExpanded] = useState(false)
  const current = result?.current
  const valid = current?.fits && !current.overlaps
  const ranked = result
    ? rank(valid ? [result.current, ...result.alternatives] : result.alternatives, goal)
    : []
  const alternatives = ranked.filter((o) => o !== current)
  const selected =
    choice && (choice === current || alternatives.includes(choice)) ? choice : (ranked[0] ?? current)
  const visible = expanded ? alternatives : alternatives.slice(0, 3)
  if (selected && selected !== current && !visible.includes(selected)) visible[2] = selected
  const angle = project.settings.supportAngle || 45
  return (
    <Dialog title="Auto Orient" wide close={close}>
      {!current || !selected ? (
        <Progress error={error} />
      ) : (
        <div className="analysis">
          <div className="analysis-intro">
            <Preview part={part} orientation={selected} angle={angle} color={project.color} />
            <div>
              <h3 title={part.name}>{part.name}</h3>
              <small>{selected.size.map((n) => fmt(n)).join(' × ')} mm</small>
              <Metric label="Height">{fmt(selected.size[2])} mm</Metric>
              <Metric label="Bed contact">{area(selected.contact)} mm²</Metric>
              <Metric label="Overhang">{area(selected.overhang)} mm²</Metric>
              <Legend />
            </div>
          </div>
          <div className="row analysis-sort">
            <strong>Optimize for</strong>
            <Select
              label="Orientation Goal"
              options={[...goals]}
              value={goal}
              onChange={(v) => {
                setGoal(v as Goal)
                setChoice(undefined)
                setExpanded(false)
              }}
            />
          </div>
          <div className="analysis-table">
            <div>
              <span>Orientation</span>
              <span>Height</span>
              <span>Contact</span>
              <span>Overhang</span>
            </div>
            {[current, ...visible].map((o) => (
              <button key={o.name} aria-pressed={selected === o} onClick={() => setChoice(o)}>
                <span>
                  {o === selected ? <Check /> : null}
                  {o.name}
                </span>
                <span>{fmt(o.size[2])}</span>
                <span>{area(o.contact)}</span>
                <span>{area(o.overhang)}</span>
              </button>
            ))}
          </div>
          {alternatives.length > 3 && (
            <button className="analysis-more" onClick={() => setExpanded(!expanded)}>
              {expanded ? 'Show Fewer' : 'Show All ' + alternatives.length + ' Alternatives'}
            </button>
          )}
          {!valid && (
            <p className="caution">
              <CircleAlert />
              Current placement{' '}
              {current.fits ? 'overlaps another object’s bounds.' : 'exceeds the build volume.'}
            </p>
          )}
          {!alternatives.length ? (
            <p>
              No other tested orientation fits at this position without overlapping nearby bounds. Try moving
              or scaling the object.
            </p>
          ) : (
            <p>
              {selected.contact < 0.001 ? (
                <strong className="caution">No flat bed contact. Review supports before printing. </strong>
              ) : selected === current && current === ranked[0] ? (
                <strong>The current orientation ranks first. </strong>
              ) : null}
              Height in mm. Areas in mm². Overhang includes bridges and downward slopes below {angle}° from
              horizontal.
            </p>
          )}
          <div className="analysis-actions">
            <button className="secondary" onClick={close}>
              Cancel
            </button>
            <button
              className="primary"
              disabled={selected === current}
              onClick={() => apply({ ...part, rotation: selected.rotation })}
            >
              Apply Orientation
            </button>
          </div>
        </div>
      )}
    </Dialog>
  )
}
