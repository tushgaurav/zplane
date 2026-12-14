import type { ExpertSettings } from './processSettings'

/** Single extruder, rectangular bed with a front-left origin. All distances are in mm. */
export interface Settings {
  bed: [number, number, number]
  nozzle: number
  layerHeight: number
  walls: number
  infill: number
  pattern: 'grid' | 'gyroid' | 'cubic' | 'rectilinear' | 'honeycomb' | 'triangles'
  supports: boolean
  brim: boolean
  speed: number
  nozzleTemp: number
  bedTemp: number
  material: string
  topLayers?: number
  bottomLayers?: number
  supportAngle?: number
  fan?: number
  retraction?: number
  supportStyle?: 'grid' | 'tree'
  brimWidth?: number
  travelSpeed?: number
  skirt?: boolean
  ironing?: boolean
  printer?: string
  expert?: Partial<ExpertSettings>
  /** Custom printer definition or start/end G-code override. Absent means the built-in defaults. */
  machine?: MachineSettings
}

export interface MachineDefinition {
  flavor: 'marlin' | 'klipper'
  nozzles: number[]
  retraction: number
  maxNozzle: number
  maxBed: number
}

export interface MachineSettings {
  /** Required for a printer that is not built in, forbidden for a built-in one. */
  definition?: MachineDefinition
  start?: string
  end?: string
}

export interface Layer {
  z: number
  /** Repeating [x0,y0,x1,y1,role], bed coordinates in mm.
   * Roles 0 travel, 1 wall, 3 sparse infill, 4 solid, 5 support, 6 adhesion. */
  segments: Float32Array
  /** Slicer-provided bead width in mm, one entry per move. */
  widths: Float32Array
  /** Bead height in mm for imported G-code. Sliced layers use the configured layer height. */
  height?: number
}

export interface SliceResult {
  gcode: string
  seconds: number
  grams: number
  meters: number
  layers: Layer[]
  warnings: string[]
}

export type Job = { triangles: Float32Array; settings: Settings; estimatesOnly?: boolean }
export type Reply = { progress: number } | { result: SliceResult } | { error: string }
