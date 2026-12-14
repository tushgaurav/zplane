import { useEffect, useRef, useState } from 'react'
import { Box, Boxes, CircleCheck, CircleAlert, Scissors, Wrench } from 'lucide-react'
import * as T from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { Dialog, Num, Row, Switch } from './controls'
import { arrange, fmt, outside, overlaps, placement, triangles, type Part, type Project } from './project'
import { MAX_TRIANGLES, prepareMesh } from './io/mesh'
import type { Edited, EditRequest, EditResponse } from './geometry/edit'
import { cutParts, localPoints, shellParts } from './geometry/editParts'
import './meshTools.css'

type Props = { project: Project; part: Part; apply: (parts: Part[]) => void; close: () => void }

export function useEditor() {
  const worker = useRef<Worker | null>(null)
  const [error, setError] = useState('')
  const [working, setWorking] = useState(false)
  function run(request: () => EditRequest, done: (result: Edited) => void) {
    worker.current?.terminate()
    setError('')
    setWorking(true)
    const finish = () => {
      worker.current?.terminate()
      worker.current = null
      setWorking(false)
    }
    const fail = (reason: unknown) => {
      finish()
      setError(reason instanceof Error ? reason.message : 'Could not edit this object. Try a smaller mesh.')
    }
    try {
      const job = request()
      const w = (worker.current = new Worker(new URL('./geometry/edit.worker.ts', import.meta.url), {
        type: 'module',
      }))
      w.onmessage = ({ data }: MessageEvent<EditResponse>) => {
        finish()
        try {
          if ('error' in data) setError(data.error)
          else done(data)
        } catch (e) {
          fail(e)
        }
      }
      w.onerror = () => fail(null)
      w.postMessage(
        job,
        Object.values(job).flatMap((v) => (v instanceof Float32Array ? [v.buffer] : [])),
      )
    } catch (e) {
      fail(e)
    }
  }
  useEffect(() => () => worker.current?.terminate(), [])
  return { run, error, working }
}

export function canReplace({ project, part }: Props, replacements: Part[]) {
  const all = project.parts.filter((p) => p !== part).concat(replacements)
  if (all.length > 1024)
    throw new Error('A project can hold 1,024 objects. Keep one piece or remove another object.')
  if (
    all.reduce((n, p) => n + (p.geometry.index ?? p.geometry.attributes.position).count, 0) >
    MAX_TRIANGLES * 3
  )
    throw new Error('The new plate exceeds 2 million triangles. Try a smaller model.')
}

export function Issue({ text }: { text: string }) {
  return text ? (
    <p className="edit-issue" role="alert">
      <CircleAlert />
      {text}
    </p>
  ) : null
}

type Keep = 'Both' | 'Upper' | 'Lower'
function CutPreview({ part, height, keep }: { part: Part; height: number; keep: Keep }) {
  const host = useRef<HTMLDivElement>(null)
  const update = useRef<(z: number, keep: Keep) => void>(() => {})
  useEffect(() => {
    const root = host.current!
    const style = getComputedStyle(root)
    const token = (name: string) => new T.Color(style.getPropertyValue('--' + name).trim())
    const {
      size: [width, depth, total],
      matrix,
    } = placement(part)
    const size = Math.max(width, depth, total)
    const renderer = new T.WebGLRenderer({ antialias: true, alpha: true })
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
    root.append(renderer.domElement)
    const scene = new T.Scene(),
      camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.01, size * 12)
    camera.up.set(0, 0, 1)
    camera.position.set(0.52 * size, -2 * size, 0.97 * size)
    const controls = new OrbitControls(camera, renderer.domElement)
    controls.target.set(0, 0, total / 2)
    controls.enablePan = false
    controls.enableZoom = false
    controls.update()
    const material = new T.ShaderMaterial({
      side: T.DoubleSide,
      uniforms: {
        plane: { value: 0 },
        keep: { value: 0 },
        accent: { value: token('action') },
        muted: { value: token('muted') },
      },
      vertexShader: `varying float z;varying vec3 n;
        void main(){
          z=(modelMatrix*vec4(position,1.)).z;
          n=normalMatrix * normal;
          gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
        }`,
      fragmentShader: `varying float z; varying vec3 n;
        uniform float plane,keep;
        uniform vec3 accent,muted;
        void main(){
          float side=z-plane;
          float line=1.-smoothstep(.6,1.6,abs(side)/max(fwidth(side),.00001));
          if(keep*side<0.)discard;
          float light=max(dot(normalize(n),normalize(vec3(-.45,.7,.7))),0.);
          vec3 tone=side>0.?accent:muted;
          vec3 col=tone*(.26+.83*light)+.12*pow(light,8.);
          if(!gl_FrontFacing)col=tone*.25;
          gl_FragColor=vec4(mix(col,vec3(1.),line),1.);
          #include <colorspace_fragment>
        }`,
    })
    const object = new T.Mesh(part.geometry, material)
    object.matrixAutoUpdate = false
    object.matrix
      .copy(matrix)
      .setPosition(matrix.elements[12] - part.x, matrix.elements[13] - part.y, matrix.elements[14])
    const sheet = new T.Mesh(
      new T.PlaneGeometry(width + size * 0.18, depth + size * 0.18),
      new T.MeshBasicMaterial({
        color: token('accent'),
        transparent: true,
        opacity: 0.14,
        depthWrite: false,
        side: T.DoubleSide,
      }),
    )
    const edge = new T.LineSegments(
      new T.EdgesGeometry(sheet.geometry),
      new T.LineBasicMaterial({ color: token('accent') }),
    )
    sheet.add(edge)
    scene.add(sheet, object)
    const render = () => renderer.render(scene, camera)
    controls.addEventListener('change', render)
    const resize = new ResizeObserver(() => {
      const w = root.clientWidth,
        h = root.clientHeight
      if (!w || !h) return
      renderer.setSize(w, h, false)
      const extent = Math.hypot(width, depth, total) * 0.57
      camera.top = extent * Math.max(1, h / w)
      camera.bottom = -camera.top
      camera.right = extent * Math.max(1, w / h)
      camera.left = -camera.right
      camera.updateProjectionMatrix()
      render()
    })
    resize.observe(root)
    update.current = (z, choice) => {
      sheet.position.z = z
      material.uniforms.plane.value = z
      material.uniforms.keep.value = choice === 'Both' ? 0 : choice === 'Lower' ? -1 : 1
      render()
    }
    return () => {
      resize.disconnect()
      controls.dispose()
      sheet.geometry.dispose()
      sheet.material.dispose()
      edge.geometry.dispose()
      edge.material.dispose()
      material.dispose()
      renderer.dispose()
      renderer.forceContextLoss()
      renderer.domElement.remove()
    }
  }, [part])
  useEffect(() => update.current(height, keep), [height, keep, part])
  return (
    <div className="edit-stage" ref={host} aria-label="Cut Preview">
      <small className="edit-upper">Upper {fmt(placement(part).size[2] - height, 2)} mm</small>
      <small className="edit-lower">Lower {fmt(height, 2)} mm</small>
      <small className="edit-orbit">Drag to orbit</small>
    </div>
  )
}

export function Cut(props: Props) {
  const { project, part, apply, close } = props
  const total = placement(part).size[2]
  const [height, setHeight] = useState(Math.round(total * 50) / 100)
  const [keep, setKeep] = useState<Keep>('Both')
  const [flip, setFlip] = useState(false)
  const { run, error, working } = useEditor()
  const max = Math.max(0.01, (Math.ceil(total * 100) - 1) / 100)
  const perform = () =>
    run(
      () => ({ kind: 'cut', points: triangles([part]), height }),
      (result) => {
        const parts = cutParts(part, result.meshes, flip, project.settings.bed, keep)
        canReplace(props, parts)
        apply(parts)
      },
    )
  return (
    <Dialog title="Cut" close={close}>
      <div className="edit-panel">
        {total < 0.02 ? (
          <Issue text="This object is too thin to cut. Scale it up or choose another orientation." />
        ) : (
          <>
            <CutPreview part={part} height={height} keep={keep} />
            <fieldset disabled={working}>
              <Row label="Cut height">
                <Num
                  label="Cut height"
                  min={0.01}
                  max={max}
                  value={height}
                  step={0.01}
                  decimals={2}
                  unit="mm"
                  onChange={setHeight}
                />
              </Row>
              <input
                className="cut-slider"
                aria-label="Cut plane"
                type="range"
                min={0.01}
                max={max}
                value={height}
                step={0.01}
                onChange={(e) => setHeight(e.target.valueAsNumber)}
              />
              <div role="group" aria-label="Keep pieces" className="edit-options">
                {(['Both', 'Upper', 'Lower'] as const).map((choice) => (
                  <button key={choice} aria-pressed={choice === keep} onClick={() => setKeep(choice)}>
                    {choice === 'Both' ? 'Keep Both' : choice + ' Only'}
                  </button>
                ))}
              </div>
              {keep !== 'Upper' && (
                <Row label="Flip lower piece onto cut face">
                  <Switch label="Flip Lower Piece" value={flip} onChange={setFlip} />
                </Row>
              )}
            </fieldset>
            <p>
              {keep === 'Both'
                ? 'Both cut surfaces will be sealed. The pieces will sit side by side on the plate.'
                : 'The cut surface will be sealed. Only the selected piece will stay on the plate.'}
            </p>
            <Issue text={error} />
            <button className="primary" disabled={working} onClick={perform}>
              <Scissors />
              {working ? 'Cutting…' : 'Apply Cut'}
            </button>
          </>
        )}
      </div>
    </Dialog>
  )
}

export function Split(props: Props) {
  const { project, part, apply, close } = props
  const { run, error, working } = useEditor()
  const [pieces, setPieces] = useState<Part[]>()
  const [pack, setPack] = useState(false)
  useEffect(() => {
    setPieces(undefined)
    run(
      () => ({ kind: 'split', points: localPoints(part), limit: 1025 - project.parts.length }),
      (result) => {
        const parts = shellParts(part, result.meshes)
        canReplace(props, parts)
        setPieces(parts)
      },
    )
  }, [part])
  const result = pieces && pack ? arrange(pieces, project.settings.bed) : pieces
  const conflict = result?.some(
    (p, i) =>
      outside(p, project.settings.bed) ||
      result.slice(i + 1).some((q) => overlaps(p, q)) ||
      project.parts.some((q) => q !== part && !q.hidden && overlaps(p, q)),
  )
  return (
    <Dialog title="Split to Objects" close={close}>
      <div className="edit-panel">
        <Issue text={error} />
        {working && <p role="status">Finding connected surfaces…</p>}
        {result &&
          (result.length === 0 ? (
            <>
              <div className="edit-summary">
                <Box />
                <strong>One Connected Shell</strong>
              </div>
              <p>
                This model is already a single connected surface. Use Cut to divide it at a specific height.
              </p>
              <button className="secondary full" onClick={close}>
                Close
              </button>
            </>
          ) : (
            <>
              <div className="edit-summary">
                <Boxes />
                <strong>{result.length} Separate Shells</strong>
              </div>
              <div className="edit-parts">
                {result.map((p, i) => (
                  <Row key={p.id} label={'Object ' + (i + 1)}>
                    <small>
                      {placement(p)
                        .size.map((n) => fmt(n, 2))
                        .join(' × ')}{' '}
                      mm
                    </small>
                  </Row>
                ))}
              </div>
              <Row label="Arrange on plate">
                <Switch label="Arrange on Plate" value={pack} onChange={setPack} />
              </Row>
              <p>
                Each shell becomes a separate object on the plate. Inner shells may represent cavities. Check
                their placement before slicing.
              </p>
              {conflict && (
                <Issue text="Some bounds overlap or extend beyond the plate. Reposition these objects after splitting." />
              )}
              <button className="primary" onClick={() => apply(result)}>
                <Boxes />
                Split Objects
              </button>
            </>
          ))}
      </div>
    </Dialog>
  )
}

export function Repair({ part, apply, close }: Props) {
  const [fill, setFill] = useState(false)
  const [result, setResult] = useState<Edited>()
  const { run, error, working } = useEditor()
  useEffect(() => {
    setResult(undefined)
    run(() => ({ kind: 'repair', points: localPoints(part), scale: part.scale, fill }), setResult)
  }, [part, fill])
  const r = result?.report
  const changed = r && (r.welded || r.collapsed || r.duplicate || r.reoriented || r.filled)
  const issues = r && (r.nonManifold || r.boundary || r.inconsistent)
  const accept = () => {
    if (result && changed) apply([{ ...part, sample: undefined, geometry: prepareMesh(result.meshes[0]) }])
  }
  return (
    <Dialog title="Mesh Repair" close={close}>
      <div className="edit-panel">
        <Issue text={error} />
        {working && <p role="status">Checking edges and winding…</p>}
        {r && (
          <>
            <div className="edit-summary">
              {issues ? <CircleAlert /> : changed ? <Wrench /> : <CircleCheck />}
              <strong>
                {changed ? 'Repair Preview' : issues ? 'Manual Review Needed' : 'No Repairs Needed'}
              </strong>
            </div>
            <Row label="Corners snapped">
              <strong>{r.welded.toLocaleString()}</strong>
            </Row>
            <Row label="Duplicate faces removed">
              <strong>{r.duplicate.toLocaleString()}</strong>
            </Row>
            <Row label="Collapsed faces removed">
              <strong>{r.collapsed.toLocaleString()}</strong>
            </Row>
            <Row label="Faces reoriented">
              <strong>{r.reoriented.toLocaleString()}</strong>
            </Row>
            <Row label="Holes closed">
              <strong>{r.filled.toLocaleString()}</strong>
            </Row>
            {issues ? (
              <Issue
                text={`Remaining edges: ${r.boundary} open, ${r.nonManifold} non-manifold.${r.inconsistent ? ' Some winding conflicts remain.' : ''}`}
              />
            ) : null}
          </>
        )}
        <Row label="Patch small planar holes">
          <Switch
            label="Patch Small Planar Holes"
            value={fill}
            onChange={(v) => {
              setResult(undefined)
              setFill(v)
            }}
          />
        </Row>
        <p>
          Snaps corners closer than a millionth of the model’s size. Optional patches cover simple openings up
          to 3 mm across. Check intentional holes. Self-intersections are not tested.
        </p>
        {changed ? (
          <button className="primary" disabled={working} onClick={accept}>
            <Wrench />
            Apply Repair
          </button>
        ) : (
          <button className="secondary full" onClick={close}>
            Done
          </button>
        )}
      </div>
    </Dialog>
  )
}
