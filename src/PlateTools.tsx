import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  Copy,
  Download,
  Ellipsis,
  Layers,
  LayoutList,
  Pencil,
  Plus,
  Trash2,
} from 'lucide-react'
import { Dialog, IconButton, MenuItem, Num, Row } from './controls'
import type { SliceResult } from './engine'
import {
  activeIndex,
  countParts,
  fill,
  footprints,
  maxParts,
  maxPlates,
  plateName,
  plateState,
  platesOf,
} from './plates'
import { printerOf } from './printers'
import { duration, fmt, partId, type Part, type Project } from './project'
import './plates.css'

type Sliced = (parts: Part[]) => SliceResult | undefined
const objects = (n: number) => (n === 1 ? '1 object' : n + ' objects')
const cost = (p: Project, grams: number) => '$' + ((p.price * grams) / 1000).toFixed(2)
const stateText = {
  empty: 'Empty',
  outside: 'Outside Build Volume',
  overlap: 'Not Sliced',
  ready: 'Not Sliced',
}

export function PlateArt({ project: p, parts }: { project: Project; parts: Part[] }) {
  const bed = p.settings.bed
  return (
    <svg className="plate-art" viewBox={`0 0 ${bed[0]} ${bed[1]}`} aria-hidden="true">
      {footprints(parts, bed).map(([x, y, w, h], i) => (
        <rect key={i} x={x} y={y} width={w} height={h} rx={Math.min(w, h) / 5} fill={p.color} />
      ))}
    </svg>
  )
}

export function PlateBar({
  project: p,
  sliced,
  menu,
  toggle,
  go,
  act,
}: {
  project: Project
  sliced: Sliced
  menu: boolean
  toggle: () => void
  go: (i: number) => void
  act: (name: string) => void
}) {
  const list = platesOf(p),
    active = activeIndex(p)
  const tabs = useRef<HTMLDivElement>(null)
  // Keep the active thumbnail in view without scrolling anything but the strip.
  useEffect(() => {
    const box = tabs.current,
      tab = box?.children[active] as HTMLElement | undefined
    if (!box || !tab) return
    const end = tab.offsetTop + tab.offsetHeight
    if (tab.offsetTop < box.scrollTop) box.scrollTop = tab.offsetTop - 1
    else if (end > box.scrollTop + box.clientHeight) box.scrollTop = end - box.clientHeight + 1
  }, [active, list.length])
  return (
    <div className="plate-bar floating" data-menu>
      <div
        className="plate-tabs"
        role="tablist"
        aria-label="Build Plates"
        aria-orientation="vertical"
        ref={tabs}
      >
        {list.map((plate, i) => {
          const result = sliced(plate.parts)
          const title = plateName(plate, i)
          return (
            <button
              key={plate.id}
              role="tab"
              aria-selected={i === active}
              aria-label={title}
              title={
                title + ' · ' + objects(plate.parts.length) + (result ? ' · ' + duration(result.seconds) : '')
              }
              className={
                'plate-tab is-' + plateState(plate.parts, p.settings.bed) + (result ? ' is-sliced' : '')
              }
              onClick={() => go(i)}
            >
              <PlateArt project={p} parts={plate.parts} />
              <b>{i + 1}</b>
            </button>
          )
        })}
      </div>
      <IconButton
        label="Add Plate"
        icon={Plus}
        side="left"
        disabled={list.length >= maxPlates}
        onClick={() => act('Add Plate')}
      />
      <IconButton label="Plate Options" icon={Ellipsis} side="left" active={menu} onClick={toggle} />
      {menu && (
        <div className="floating menu pop plate-menu">
          <MenuItem icon={LayoutList} label="All Plates" onClick={() => act('All Plates')} />
          <hr />
          <MenuItem
            icon={Pencil}
            label="Rename Plate"
            disabled={list.length < 2}
            onClick={() => act('Rename Plate')}
          />
          <MenuItem
            icon={Copy}
            label="Duplicate Plate"
            disabled={list.length >= maxPlates || !p.parts.length}
            onClick={() => act('Duplicate Plate')}
          />
          <MenuItem icon={ArrowUp} label="Move Up" disabled={!active} onClick={() => act('Move Up')} />
          <MenuItem
            icon={ArrowDown}
            label="Move Down"
            disabled={active === list.length - 1}
            onClick={() => act('Move Down')}
          />
          <hr />
          <MenuItem
            danger
            icon={Trash2}
            label={list.length > 1 ? 'Delete Plate' : 'Clear Plate'}
            disabled={list.length < 2 && !p.parts.length}
            onClick={() => act('Delete Plate')}
          />
        </div>
      )}
    </div>
  )
}

export function PlateList({
  project: p,
  sliced,
  open,
  sliceAll,
  exportAll,
  close,
}: {
  project: Project
  sliced: Sliced
  open: (i: number) => void
  sliceAll: () => void
  exportAll: () => void
  close: () => void
}) {
  const list = platesOf(p),
    active = activeIndex(p),
    bed = p.settings.bed
  const model = printerOf(p.settings)?.output === '3mf'
  const rows = list.map((plate) => ({
    plate,
    state: plateState(plate.parts, bed),
    result: sliced(plate.parts),
  }))
  const done = rows.filter((r) => r.result)
  const pending = rows.filter((r) => !r.result && r.state !== 'empty')
  // Layer actions are written at export, which needs a slice of their plate.
  const unsliced = pending
    .filter((r) => r.plate.actions?.length)
    .map((r) => plateName(r.plate, list.indexOf(r.plate)))
  const total = done.reduce(
    (sum, { result }) => ({ seconds: sum.seconds + result!.seconds, grams: sum.grams + result!.grams }),
    { seconds: 0, grams: 0 },
  )
  const ready = model ? rows.some((r) => r.state !== 'empty') : done.some((r) => r.result!.gcode)
  return (
    <Dialog title="All Plates" close={close} wide>
      <div className="plate-list">
        {rows.map(({ plate, state, result }, i) => (
          <button key={plate.id} className={i === active ? 'chosen' : ''} onClick={() => open(i)}>
            <span className={'plate-tab is-' + state + (result ? ' is-sliced' : '')}>
              <PlateArt project={p} parts={plate.parts} />
            </span>
            <span>
              <strong>{plateName(plate, i)}</strong>
              <small>{objects(plate.parts.length)}</small>
            </span>
            {result ? (
              <span className="plate-figures">
                <strong>{duration(result.seconds)}</strong>
                <small>
                  {fmt(result.grams)} g · {cost(p, result.grams)}
                </small>
              </span>
            ) : (
              <span className={'plate-figures is-' + state}>
                <small>{stateText[state]}</small>
              </span>
            )}
          </button>
        ))}
      </div>
      <Row label={`Sliced ${done.length} of ${rows.length - rows.filter((r) => r.state === 'empty').length}`}>
        <strong>
          {done.length
            ? `${duration(total.seconds)} · ${fmt(total.grams)} g · ${cost(p, total.grams)}`
            : 'No estimate yet'}
        </strong>
      </Row>
      <p>
        Every plate prints with the same printer, filament and print settings. Each one is sliced and exported
        as its own file.
      </p>
      {!model && unsliced.length > 0 && (
        <p className="caution">
          {unsliced.join(', ')} {unsliced.length === 1 ? 'has' : 'have'} layer actions but{' '}
          {unsliced.length === 1 ? 'is' : 'are'} not sliced, so the export would leave{' '}
          {unsliced.length === 1 ? 'it' : 'them'} out. Slice all plates first.
        </p>
      )}
      <div className="plate-actions">
        <button className="secondary" disabled={!pending.length} onClick={sliceAll}>
          <Layers />
          {pending.length ? 'Slice All Plates' : 'All Plates Sliced'}
        </button>
        <button className="primary" disabled={!ready} onClick={exportAll}>
          <Download />
          {model ? 'Export All as 3MF' : 'Export All G-Code'}
        </button>
      </div>
    </Dialog>
  )
}

export function Copies({
  project: p,
  part,
  apply,
  close,
}: {
  project: Project
  part: Part
  apply: (next: Project, added: Part[], moved: number, to: number[]) => void
  close: () => void
}) {
  const max = Math.min(500, maxParts - countParts(p))
  const [count, setCount] = useState(Math.min(1, max))
  const plan = (n: number) => {
    const name = part.name.replace(/ copy( \d+)?$/, '') + ' copy'
    const added = Array.from({ length: n }, () => ({ ...part, id: partId(), name }))
    return { added, ...fill(p, [...p.parts, ...added]) }
  }
  const { added, project, moved, to } = useMemo(() => plan(count), [p, part, count])
  const list = platesOf(project)
  // The largest count that leaves every object on this plate.
  const fit = () => {
    let low = 0,
      high = max
    while (low < high) {
      const middle = Math.ceil((low + high) / 2)
      if (plan(middle).moved) high = middle - 1
      else low = middle
    }
    setCount(Math.max(1, low))
  }
  return (
    <Dialog title="Make Copies" close={close}>
      <Row label="Copies">
        <Num label="Copies" value={count} min={1} max={Math.max(1, max)} buttons onChange={setCount} />
      </Row>
      <p>
        {max < 1
          ? 'This project already holds 1,024 objects.'
          : moved
            ? `${objects(moved)} will not fit on this plate and will go to ${
                to.length === 1 ? plateName(list[to[0]], to[0]) : to.length + ' other plates'
              }. The project will have ${list.length} plates.`
            : `Everything fits on this plate after arranging it.`}
      </p>
      <div className="plate-actions">
        <button className="secondary" disabled={max < 1} onClick={fit}>
          Fill This Plate
        </button>
        <button className="primary" disabled={max < 1} onClick={() => apply(project, added, moved, to)}>
          <Copy />
          {count === 1 ? 'Make 1 Copy' : `Make ${count} Copies`}
        </button>
      </div>
    </Dialog>
  )
}

export function MoveToPlate({
  project: p,
  part,
  move,
  close,
}: {
  project: Project
  part: Part
  move: (to: number) => void
  close: () => void
}) {
  const list = platesOf(p),
    active = activeIndex(p)
  return (
    <Dialog title="Move to Plate" close={close}>
      <p>Choose where “{part.name}” should print. It keeps its rotation and scale.</p>
      <div className="plate-list">
        {list.map(
          (plate, i) =>
            i !== active && (
              <button key={plate.id} onClick={() => move(i)}>
                <span className={'plate-tab is-' + plateState(plate.parts, p.settings.bed)}>
                  <PlateArt project={p} parts={plate.parts} />
                </span>
                <span>
                  <strong>{plateName(plate, i)}</strong>
                  <small>{objects(plate.parts.length)}</small>
                </span>
              </button>
            ),
        )}
        <button disabled={list.length >= maxPlates} onClick={() => move(list.length)}>
          <span className="plate-tab is-empty">
            <Plus />
          </span>
          <span>
            <strong>New Plate</strong>
            <small>{plateName(undefined, list.length)}</small>
          </span>
        </button>
      </div>
    </Dialog>
  )
}
