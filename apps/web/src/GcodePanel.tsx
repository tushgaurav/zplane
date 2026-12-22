import { Clock3, Cylinder, Layers, FolderOpen } from 'lucide-react'
import { Row } from './controls'
import { duration, fmt } from './project'
import type { GcodeView } from './io/gcode'

export function GcodePanel({
  view,
  paths,
  setPaths,
  open,
  layer,
}: {
  view: GcodeView
  paths: boolean[]
  setPaths: (paths: boolean[]) => void
  open: () => void
  layer: number
}) {
  const [x, y, right, back] = view.bounds
  return (
    <div className="preview-info">
      <h3>G-Code Viewer</h3>
      <p className="file-caption">{view.filename}</p>
      {view.thumbnail && (
        <img className="file-thumbnail" src={view.thumbnail} alt="Picture embedded in the file" />
      )}
      <div className="summary">
        <div>
          <Clock3 />
          {view.timed ? 'Print time' : 'Motion est.'}
          <strong>{view.seconds ? duration(view.seconds) : '—'}</strong>
        </div>
        <div>
          <Cylinder />
          Extrusion<strong>{fmt(view.meters, 2)} m</strong>
        </div>
        <div>
          <Layers />
          Layers<strong>{view.layers.length}</strong>
        </div>
      </div>
      <Row label="Source">
        <strong>{view.source}</strong>
      </Row>
      <Row label="Footprint">
        <strong>
          {fmt(right - x)} × {fmt(back - y)} mm
        </strong>
      </Row>
      {view.grams > 0 && (
        <Row label="Filament">
          <strong>{fmt(view.grams, 2)} g</strong>
        </Row>
      )}
      <Row label="Moves on layer">
        <strong>{(view.layers[layer - 1]?.segments.length / 5).toLocaleString()}</strong>
      </Row>
      <button className="secondary full" onClick={open}>
        <FolderOpen />
        Open Another File
      </button>
      {view.outside && (
        <p className="caution">Some paths extend beyond the current printer’s build volume.</p>
      )}
      {view.warnings.map((w) => (
        <p key={w} className="caution">
          {w}
        </p>
      ))}
      <p>
        Read-only preview on the current plate. Layers follow the slicer’s markers, or extrusion height when a
        file has none. Travel and line widths are approximate. Machine macros are ignored.
      </p>
    </div>
  )
}
