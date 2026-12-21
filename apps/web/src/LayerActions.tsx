import { useState, type CSSProperties, type ReactNode } from 'react'
import {
  CodeXml,
  Fan,
  MapPinPlus,
  Palette,
  Pause,
  Thermometer,
  Trash2,
  TrendingUp,
  type LucideIcon,
} from 'lucide-react'
import { IconButton, MenuItem, Num } from './controls'
import {
  actionGcode,
  actionProblem,
  actionTitles,
  advanceAt,
  commandsFor,
  defaultCommands,
  filamentColors,
  flavorOf,
  heightAt,
  maxActions,
  snapLayer,
  sortActions,
  type ActionKind,
  type LayerAction,
} from './engine/layerActions'
import type { Layer, MachineSettings, Settings } from './engine/types'
import { colors, fmt, partId } from './project'
import './layers.css'

export const actionIcons: Record<ActionKind, LucideIcon> = {
  pause: Pause,
  filament: Palette,
  temperature: Thermometer,
  fan: Fan,
  gcode: CodeXml,
  advance: TrendingUp,
}
const addable: ActionKind[] = ['pause', 'filament', 'temperature', 'fan', 'gcode']

export const bambuNote =
  'Bambu Lab printers get a 3MF that Bambu Studio slices again, so Zplane cannot write commands at a layer for them. Bambu Studio opens that file as geometry only and ignores layer actions in it. Add pauses and filament changes in Bambu Studio with the + on its layer slider.'

/** Why layer actions cannot be used with these settings, or an empty string. */
export const actionsBlocked = (s: Settings) => (flavorOf(s) ? '' : bambuNote)

export function newAction(
  kind: ActionKind,
  index: number,
  layers: Pick<Layer, 'z'>[],
  s: Settings,
  current: string,
): LayerAction {
  const action: LayerAction = { id: partId(), z: heightAt(index, layers), kind }
  // Half way round the palette from the color in use, so the change stands out.
  if (kind === 'filament') action.color = colors[(Math.max(0, colors.indexOf(current)) + 6) % colors.length]
  if (kind === 'temperature') action.value = Math.round(s.nozzleTemp)
  if (kind === 'fan') action.value = Math.round(s.fan ?? 100)
  if (kind === 'gcode') action.gcode = ''
  return action
}

/** What happens at the printer, in plain words. */
export function actionHelp(a: LayerAction, s: Settings) {
  const klipper = flavorOf(s) === 'klipper'
  const { pause, filament } = commandsFor(s)
  const park = 'The nozzle lifts 10 mm and parks at the back left.'
  switch (a.kind) {
    case 'pause':
      return `${park} The printer runs ${pause.split('\n')[0]} and waits. Resume from its screen.${
        klipper ? ' PAUSE needs [pause_resume] in your Klipper config.' : ''
      }`
    case 'filament':
      return filament.trim() === 'M600'
        ? `${park} The printer runs M600: it unloads the filament and waits. Load the new color, purge until it flows clean, then confirm on its screen.`
        : `${park} The printer runs ${filament.split('\n')[0]} and waits. Swap the filament from its screen, purge until the new color flows clean, then resume.`
    case 'temperature':
      return `The nozzle target changes to ${a.value} °C without waiting. Later temperature changes from the slicer are left out.`
    case 'fan':
      return `The part cooling fan runs at ${a.value}% from here. Later fan changes from the slicer are left out.`
    case 'gcode':
      return 'These commands run as written before this layer prints.'
    case 'advance':
      return `Pressure advance rises with height: ${a.value} + height × ${a.step}. Measure the height where the corners look best and enter it below.`
  }
}

type Mark = { index: number; label: string; kind?: ActionKind; color?: string }

/** Places action markers and the filament color band over the layer slider. */
export function LayerTrack({
  count,
  marks,
  band,
  jump,
  children,
}: {
  count: number
  marks: Mark[]
  band?: string[]
  jump: (layer: number) => void
  children: ReactNode
}) {
  const at = (i: number) => (count > 1 ? i / (count - 1) : 0)
  let gradient = ''
  if (band && band.some((c) => c !== band[0])) {
    const stops: string[] = []
    band.forEach((c, i) => {
      if (i && c === band[i - 1]) return
      const from = (Math.max(0, at(i) - 0.5 / count) * 100).toFixed(2) + '%'
      if (i) stops.push(`${band[i - 1]} ${from}`)
      stops.push(`${c} ${from}`)
    })
    gradient = `linear-gradient(90deg, ${stops.join(', ')})`
  }
  return (
    <div className="layer-track">
      {children}
      {gradient && <i className="filament-band" style={{ background: gradient }} aria-hidden />}
      {marks.map((m, k) => (
        <button
          key={k}
          className="layer-mark"
          data-kind={m.kind}
          style={{ '--at': at(m.index), '--mark': m.color } as CSSProperties}
          aria-label={`Layer ${m.index + 1}: ${m.label}`}
          title={`Layer ${m.index + 1}: ${m.label}`}
          onClick={() => jump(m.index + 1)}
        />
      ))}
    </div>
  )
}

export function actionMarks(actions: LayerAction[] | undefined, layers: Pick<Layer, 'z'>[]): Mark[] {
  return (actions ?? []).flatMap((a) => {
    const index = snapLayer(a.z, layers)
    return index < 0 ? [] : [{ index, kind: a.kind, label: actionTitles[a.kind], color: a.color }]
  })
}

export function AddLayerAction({
  open,
  toggle,
  blocked,
  add,
}: {
  open: boolean
  toggle: () => void
  blocked: string
  add: (kind: ActionKind) => void
}) {
  return (
    <div className="relative add-action" data-menu>
      <IconButton
        label="Add Layer Action"
        icon={MapPinPlus}
        shortcut="A"
        side="top"
        active={open}
        onClick={toggle}
      />
      {open && (
        <div className="floating menu pop add-action-menu" role="menu">
          {blocked ? (
            <p>{blocked}</p>
          ) : (
            addable.map((kind) => (
              <MenuItem
                key={kind}
                icon={actionIcons[kind]}
                label={actionTitles[kind]}
                onClick={() => add(kind)}
              />
            ))
          )}
        </div>
      )}
    </div>
  )
}

function GcodeField({
  label,
  value,
  placeholder,
  commit,
}: {
  label: string
  value: string
  placeholder?: string
  commit: (text: string) => void
}) {
  const [text, setText] = useState<string | null>(null)
  const [error, setError] = useState('')
  return (
    <label className="action-gcode">
      <span>{label}</span>
      <textarea
        aria-label={label}
        rows={Math.min(6, Math.max(2, (text ?? value).split('\n').length))}
        spellCheck={false}
        value={text ?? value}
        placeholder={placeholder}
        onChange={(e) => {
          setText(e.target.value)
          try {
            actionGcode(e.target.value, label)
            setError('')
          } catch (err) {
            setError((err as Error).message)
          }
        }}
        onBlur={() => {
          if (text === null) return
          if (!error) commit(text)
          setText(null)
          setError('')
        }}
        onKeyDown={(e) => e.key === 'Escape' && e.currentTarget.blur()}
      />
      {error && (
        <small className="caution" role="alert">
          {error}
        </small>
      )}
    </label>
  )
}

export function LayerActionList({
  actions = [],
  layers,
  layer,
  settings: s,
  color,
  change,
  jump,
  setMachine,
  applyAdvance,
}: {
  actions?: LayerAction[]
  layers?: Layer[]
  layer: number
  settings: Settings
  color: string
  change: (actions: LayerAction[]) => void
  jump: (layer: number) => void
  setMachine: (machine: MachineSettings | undefined) => void
  applyAdvance: (value: number) => void
}) {
  const [heights, setHeights] = useState<Record<string, number>>({})
  const blocked = actionsBlocked(s)
  const flavor = flavorOf(s)
  const update = (id: string, patch: Partial<LayerAction>) =>
    change(sortActions(actions.map((a) => (a.id === id ? { ...a, ...patch } : a))))
  const band = layers && filamentColors(actions, layers, color)
  const commands = commandsFor(s)
  const setCommand = (key: 'pause' | 'filament', text: string) => {
    const machine: MachineSettings = {
      ...s.machine,
      [key]: text.trim() ? text.replace(/\s+$/, '') : undefined,
    }
    if (machine[key] === undefined || machine[key] === defaultCommands[flavor ?? 'marlin'][key])
      delete machine[key]
    setMachine(Object.values(machine).some((v) => v !== undefined) ? machine : undefined)
  }
  return (
    <section className="layer-actions" aria-label="Layer actions">
      <header>
        <h3>
          Layer actions <small>{actions.length || ''}</small>
        </h3>
        {actions.length > 0 && (
          <button className="link" onClick={() => change([])}>
            Clear All
          </button>
        )}
      </header>
      {blocked ? (
        <p className="caution">{blocked}</p>
      ) : (
        !actions.length && (
          <p>
            Pause for magnets or nuts, change filament for a second color, or change the temperature or fan at
            the current layer. Use the pin next to the layer slider or press A.
          </p>
        )
      )}
      {actions.length >= maxActions && (
        <p className="caution">This plate holds the maximum of {maxActions} actions.</p>
      )}
      <ul>
        {actions.map((a) => {
          const index = layers ? snapLayer(a.z, layers) : -1
          const problem = actionProblem(a, layers, s)
          const Icon = actionIcons[a.kind]
          const height = heights[a.id]
          return (
            <li key={a.id} className={index + 1 === layer ? 'current' : ''} data-kind={a.kind}>
              <div className="action-head">
                <Icon />
                <strong>{actionTitles[a.kind]}</strong>
                <button
                  className="action-layer"
                  disabled={index < 0}
                  onClick={() => jump(index + 1)}
                  title="Show This Layer"
                >
                  {index >= 0 ? `Layer ${index + 1} · ${fmt(layers![index].z, 2)} mm` : `${fmt(a.z, 2)} mm`}
                </button>
                <IconButton
                  label="Delete Action"
                  icon={Trash2}
                  side="left"
                  onClick={() => change(actions.filter((b) => b.id !== a.id))}
                />
              </div>
              {a.kind === 'filament' && (
                <div className="action-colors" role="radiogroup" aria-label="Filament color">
                  {colors.map((c) => (
                    <button
                      key={c}
                      role="radio"
                      aria-checked={a.color === c}
                      aria-label={'Color ' + c}
                      style={{ background: c }}
                      onClick={() => update(a.id, { color: c })}
                    />
                  ))}
                  <label className="action-custom-color" title="Custom Color">
                    <input
                      type="color"
                      aria-label="Custom color"
                      value={a.color}
                      onChange={(e) => update(a.id, { color: e.target.value })}
                    />
                  </label>
                </div>
              )}
              {a.kind === 'temperature' && (
                <div className="action-value">
                  <span>Nozzle temperature</span>
                  <Num
                    label="Nozzle temperature"
                    value={a.value!}
                    unit="°C"
                    min={150}
                    max={450}
                    step={5}
                    onChange={(value) => update(a.id, { value })}
                  />
                </div>
              )}
              {a.kind === 'fan' && (
                <div className="action-value">
                  <span>Fan speed</span>
                  <Num
                    label="Fan speed"
                    value={a.value!}
                    unit="%"
                    max={100}
                    step={5}
                    onChange={(value) => update(a.id, { value })}
                  />
                </div>
              )}
              {a.kind === 'gcode' && (
                <GcodeField
                  label="Custom G-code"
                  value={a.gcode!}
                  placeholder="M117 Insert nut"
                  commit={(gcode) => update(a.id, { gcode })}
                />
              )}
              {a.kind === 'advance' && (
                <>
                  <div className="action-value">
                    <span>Start value</span>
                    <Num
                      label="Start value"
                      value={a.value!}
                      min={0}
                      max={2}
                      step={0.005}
                      decimals={4}
                      onChange={(value) => update(a.id, { value })}
                    />
                  </div>
                  <div className="action-value">
                    <span>Rise per mm</span>
                    <Num
                      label="Rise per mm"
                      value={a.step!}
                      min={0}
                      max={0.1}
                      step={0.0005}
                      decimals={4}
                      onChange={(step) => update(a.id, { step })}
                    />
                  </div>
                  <div className="action-value">
                    <span>Best height</span>
                    <Num
                      label="Best height"
                      value={height ?? 0}
                      unit="mm"
                      max={1000}
                      step={0.5}
                      decimals={1}
                      onChange={(h) => setHeights({ ...heights, [a.id]: h })}
                    />
                  </div>
                  {height !== undefined && (
                    <button className="secondary full" onClick={() => applyAdvance(advanceAt(a, height))}>
                      Use Pressure Advance {advanceAt(a, height)}
                    </button>
                  )}
                </>
              )}
              <p>{actionHelp(a, s)}</p>
              {problem && <p className="caution">{problem}</p>}
            </li>
          )
        })}
      </ul>
      {band && band.some((c) => c !== color) && (
        <p className="filament-key">
          {band.map((c, i) =>
            i && c === band[i - 1] ? null : (
              <span key={i}>
                <i style={{ background: c }} />
                {i ? `From layer ${i + 1}` : 'Start'}
              </span>
            ),
          )}
        </p>
      )}
      {!blocked && (
        <details className="printer-commands">
          <summary>Printer commands</summary>
          <p>
            Written for every Pause and Change Filament on this printer. Zplane parks the nozzle before them
            and returns after.{' '}
            {flavor === 'klipper'
              ? 'PAUSE needs [pause_resume]. Use M600 only if your config defines that macro.'
              : 'M0 waits for a click on the printer screen. M600 needs filament change support in the firmware.'}
          </p>
          <GcodeField
            label="Pause G-code"
            value={commands.pause}
            commit={(text) => setCommand('pause', text)}
          />
          <GcodeField
            label="Filament change G-code"
            value={commands.filament}
            commit={(text) => setCommand('filament', text)}
          />
        </details>
      )}
    </section>
  )
}
