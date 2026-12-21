import type { ExpertSettings } from './processSettings'

/** Single extruder, rectangular bed with a front-left origin. All distances are in mm. */
export interface Settings {
  bed: [number, number, number]
  nozzle: number
  layerHeight: number
  walls: number
  infill: number
  pattern: 'grid' | 'gyroid' | 'cubic' | 'rectilinear' | 'honeycomb' | 'triangles' | 'crosshatch'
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
  /** 'tree' is the kernel's light tree, kept for older projects. 'organic' is the full tree support. */
  supportStyle?: 'grid' | 'tree' | 'organic'
  brimWidth?: number
  travelSpeed?: number
  skirt?: boolean
  ironing?: boolean
  /** Spiral vase mode: one continuous outer wall. */
  spiral?: boolean
  /** First layer temperatures in °C. Filament settings, so process presets never carry them. */
  firstNozzleTemp?: number
  firstBedTemp?: number
  printer?: string
  expert?: Partial<ExpertSettings>
  /** Custom printer definition or start/end G-code override. Absent means the built-in defaults. */
  machine?: MachineSettings
  /** Filament properties beyond the temperatures and fan above. Absent means the built-in generic `material`. */
  filament?: FilamentSettings
  /** Desktop app only: the OrcaSlicer process preset to build on, by name. Absent means the vendor's preset
   * closest to the layer height. Zplane's own settings still apply on top of it. */
  orcaProcess?: string
}

/** One filament. `material` in Settings holds its type, such as PETG-CF. Optional cooling, pressure advance
 * and retraction values replace the process defaults, but an expert override still wins. */
export interface FilamentSettings {
  name: string
  vendor?: string
  /** mm */
  diameter: number
  /** g/cm³ */
  density: number
  /** Maximum volumetric speed in mm³/s. */
  maxFlow: number
  /** Multiplies the process flow ratio. */
  flowRatio: number
  pressureAdvance?: number
  fanOffLayers?: number
  fullFanLayer?: number
  minLayerTime?: number
  retraction?: number
  retractSpeed?: number
  zHop?: number
  minTravel?: number
}

export interface MachineDefinition {
  flavor: 'marlin' | 'klipper'
  nozzles: number[]
  retraction: number
  maxNozzle: number
  maxBed: number
  /** Retraction speed in mm/s and Z-hop in mm, applied as expert overrides when the printer is chosen. */
  retractSpeed?: number
  zHop?: number
  /** Firmware limits for the time estimate. Unset values keep the engine defaults. */
  motion?: MotionLimits
}

/** Speeds in mm/s, accelerations in mm/s², jerk in mm/s. */
export interface MotionLimits {
  speedXY?: number
  speedZ?: number
  speedE?: number
  accelXY?: number
  accelZ?: number
  accelE?: number
  accelPrint?: number
  accelTravel?: number
  accelRetract?: number
  jerkXY?: number
  jerkZ?: number
  jerkE?: number
}

export interface MachineSettings {
  /** Required for a printer that is not built in, forbidden for a built-in one. */
  definition?: MachineDefinition
  start?: string
  end?: string
  /** Commands for a Pause layer action. Absent means the flavor's default. */
  pause?: string
  /** Commands for a Change Filament layer action. Absent means the flavor's default. */
  filament?: string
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
  /** Commanded feed rate in mm/s, one per move. Absent when the source states none. */
  speeds?: Float32Array
  /** Volumetric flow in mm³/s at the commanded feed rate, one per move. 0 for travel. */
  flows?: Float32Array
  /** Modeled seconds for the layer, including retraction and Z moves. */
  seconds?: number
  /** Seconds per feature slot: roles 0 to 6, then 7 for retraction, Z moves and waits. */
  roleTime?: Float32Array
  /** Filament in mm per feature slot. */
  roleFilament?: Float32Array
}

export interface SliceResult {
  gcode: string
  seconds: number
  grams: number
  meters: number
  layers: Layer[]
  warnings: string[]
  /** Zplane's own motion model total before layer and feature times were scaled to `seconds`. */
  modelSeconds?: number
  /** Thumbnail sizes the printer's OrcaSlicer preset asks for, such as '96x96,300x300'. */
  thumbnails?: string
}

export type Job = { triangles: Float32Array; settings: Settings; estimatesOnly?: boolean }
export type Reply = { progress: number } | { result: SliceResult } | { error: string }
