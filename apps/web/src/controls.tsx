import { useId, useState, useRef, useEffect, useLayoutEffect, type ReactNode } from 'react'
import { Check, ChevronDown, Minus, Plus, X, type LucideIcon } from 'lucide-react'
export function IconButton({
  label,
  icon: Icon,
  active,
  disabled,
  onClick,
  side = 'bottom',
  shortcut,
  children,
  className = '',
}: {
  label: string
  icon?: LucideIcon
  active?: boolean
  disabled?: boolean
  onClick: () => void
  side?: 'top' | 'bottom' | 'right' | 'left'
  shortcut?: string
  children?: ReactNode
  className?: string
}) {
  return (
    <button
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={'icon-btn ' + className + (active ? ' active' : '')}
    >
      {Icon ? <Icon /> : children}
      <span className={'tip ' + side} role="tooltip">
        {label}
        {shortcut && <kbd>{shortcut}</kbd>}
      </span>
    </button>
  )
}
export function Switch({
  label,
  value,
  onChange,
}: {
  label: string
  value: boolean
  onChange: (value: boolean) => void
}) {
  return (
    <button
      className="switch"
      role="switch"
      aria-label={label}
      aria-checked={value}
      onClick={() => onChange(!value)}
    >
      <span />
    </button>
  )
}
export function Num({
  label,
  value,
  onChange,
  unit = '',
  min = 0,
  max = 1000,
  step = 1,
  decimals = 0,
  buttons = false,
}: {
  label: string
  value: number
  onChange: (n: number) => void
  unit?: string
  min?: number
  max?: number
  step?: number
  decimals?: number
  buttons?: boolean
}) {
  const [text, setText] = useState<string | null>(null)
  const stepLabel = label.replace(/\b[a-z]/g, (letter) => letter.toUpperCase())
  const commit = (v: number) => {
    const next = Math.min(max, Math.max(min, Number(v.toFixed(decimals))))
    if (Number.isFinite(next) && Math.abs(next - value) > 1e-7) onChange(next)
    setText(null)
  }
  return (
    <div className={'num' + (buttons ? ' steps' : '')}>
      {buttons && (
        <button
          aria-label={'Decrease ' + stepLabel}
          disabled={value <= min}
          onClick={() => commit(value - step)}
        >
          <Minus />
        </button>
      )}
      <input
        type="number"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={text ?? value.toFixed(decimals)}
        onFocus={(e) => e.target.select()}
        onChange={(e) => setText(e.target.value)}
        onBlur={(e) => {
          if (e.target.value === '') setText(null)
          else commit(Number(e.target.value))
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
          else if (e.key === 'Escape') {
            e.stopPropagation()
            e.currentTarget.value = String(value)
            e.currentTarget.blur()
          }
        }}
      />
      {unit && <span>{unit}</span>}
      {buttons && (
        <button
          aria-label={'Increase ' + stepLabel}
          disabled={value >= max}
          onClick={() => commit(value + step)}
        >
          <Plus />
        </button>
      )}
    </div>
  )
}
export function Select({
  label,
  value,
  options,
  onChange,
  icon: Icon,
}: {
  label: string
  value: string
  options: string[]
  onChange: (s: string) => void
  icon?: LucideIcon
}) {
  return (
    <div className="select">
      {Icon && <Icon />}
      <span>{value}</span>
      <ChevronDown />
      <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => (
          <option key={o}>{o}</option>
        ))}
      </select>
    </div>
  )
}
export function Row({
  label,
  icon: Icon,
  children,
}: {
  label: string
  icon?: LucideIcon
  children: ReactNode
}) {
  return (
    <div className="row" data-field={label}>
      <span>
        {Icon && <Icon />}
        {label}
      </span>
      {children}
    </div>
  )
}
export function Dialog({
  title,
  close,
  children,
  wide = false,
}: {
  title: string
  close: () => void
  children: ReactNode
  wide?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  // The body is added once the dialog is open. A closed dialog's fields cannot take focus, so
  // an autoFocus inside it would be lost and the Close button would keep the focus.
  const [open, setOpen] = useState(false)
  useLayoutEffect(() => {
    ref.current?.showModal()
    setOpen(true)
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
      className={wide ? 'wide' : ''}
    >
      <div className="dialog">
        <header>
          <h2>{title}</h2>
          <IconButton icon={X} label="Close" onClick={close} />
        </header>
        {open && children}
      </div>
    </dialog>
  )
}
export function MenuItem({
  label,
  icon: Icon,
  onClick,
  shortcut,
  checked,
  danger,
  disabled,
}: {
  label: string
  icon: LucideIcon
  onClick: () => void
  shortcut?: string
  checked?: boolean
  danger?: boolean
  disabled?: boolean
}) {
  return (
    <button className={'menuitem' + (danger ? ' red' : '')} disabled={disabled} onClick={onClick}>
      <Icon />
      {label}
      {shortcut && <kbd>{shortcut}</kbd>}
      {checked && <Check className="check" />}
    </button>
  )
}
export function PrinterArt() {
  const id = useId()
  return (
    <svg className="printer-art" viewBox="0 0 62 62" aria-hidden>
      <defs>
        <linearGradient id={id + 'rail'} x2="1" y2=".1">
          <stop stopColor="#717b8a" />
          <stop offset=".45" stopColor="#2b3340" />
          <stop offset="1" stopColor="#111721" />
        </linearGradient>
        <linearGradient id={id + 'floor'} x2=".3" y2="1">
          <stop stopColor="#737a88" />
          <stop offset="1" stopColor="#343c49" />
        </linearGradient>
      </defs>
      <path d="M6 46 25 37 55 43 39 55 6 51Z" fill="#b5bdce" opacity=".55" />
      <path d="M7 43 23 36 54 40 39 50Z" fill="#585e69" />
      <path d="M7 43 39 49 39 56 7 50Z" fill="#222831" />
      <path d="M39 49 54 40V47L39 56Z" fill="#101722" />
      <path d="M12 50v3l6 1v-3M32 54v3l5 1v-3M48 49v3l4-2v-3" fill="#202931" />
      <path d="M14 9 18 9 18 44 14 44Z M46 12 50 12 50 46 46 46Z" fill={`url(#${id}rail)`} />
      <path d="M14 8 17 6 51 9 51 13 47 15 14 12Z" fill="#171f29" />
      <path d="M14 8 47 11 51 9 17 6" fill="#70798a" />
      <path d="M16 12V43M48 15V46M45 15V44" stroke="#838b99" strokeWidth=".8" />
      <path d="M18 19V5H30" fill="none" stroke="#1a2533" strokeWidth="2" />
      <path d="M25 2h8v8h-8z" fill="#464f60" />
      <ellipse cx="25" cy="6" rx="2.3" ry="5.1" fill="#242c35" />
      <ellipse cx="33" cy="6" rx="2.3" ry="5.1" fill="#121722" />
      <path d="M11 25 50 29 50 33 11 29Z" fill="#171f27" />
      <path d="M12 25 50 29" stroke="#636f81" strokeWidth="1.2" />
      <path d="M25 23 34 24 34 32 25 31Z" fill="#262d34" />
      <circle cx="29" cy="27.5" r="3" fill="#495363" />
      <circle cx="29" cy="27.5" r="2.2" fill="#151924" />
      <path d="M28 32h3l-1 3Z" fill="#ed9d38" />
      <path d="M6 39 22 33 50 36 36 44 6 41Z" fill="#1b1f25" />
      <path d="M6 39 22 33 50 36 36 43Z" fill={`url(#${id}floor)`} />
      <path d="M42 48 48 40 60 42 56 52Z" fill="#181c22" />
      <path d="M45 47 49 42 57 43 54 49Z" fill="#6187bc" />
      <circle cx="55" cy="50" r="1.1" fill="#c5c9d1" />
      <path d="M10 27C4 13 18 14 28 23" fill="none" stroke="#242f43" strokeWidth="1.2" />
    </svg>
  )
}
export function Spool({ color }: { color: string }) {
  return (
    <svg className="printer-art" viewBox="0 0 62 62" style={{ color }} aria-hidden>
      <defs>
        <linearGradient id="reel" x1="0" x2=".12" y2="1">
          <stop stopColor="#050709" stopOpacity=".52" />
          <stop offset=".32" stopColor="white" stopOpacity=".32" />
          <stop offset=".56" stopColor="white" stopOpacity="0" />
          <stop offset="1" stopOpacity=".56" />
        </linearGradient>
        <linearGradient id="case" x2=".7" y2="1">
          <stop stopColor="#717b8c" />
          <stop offset=".5" stopColor="#272e3c" />
          <stop offset="1" stopColor="#0e141c" />
        </linearGradient>
      </defs>
      <g transform="rotate(15 31 31)">
        <ellipse cx="21" cy="31" rx="15" ry="24" fill="url(#case)" />
        <ellipse cx="23" cy="31" rx="15" ry="23" fill="#141c2b" />
        <path d="M22 11H43V51H22A13 20 0 0 1 22 11Z" fill="currentColor" />

        <path d="M22 11H43V51H22A13 20 0 0 1 22 11Z" fill="url(#reel)" />
        {Array.from({ length: 17 }, (_, i) => (
          <path
            key={i}
            d={'M' + (22 + i * 1.1) + ' 11a13 20 0 0 0 0 40'}
            fill="none"
            stroke="#080c26"
            strokeWidth=".35"
            opacity=".35"
          />
        ))}
        <ellipse cx="39" cy="31" rx="15.5" ry="24.5" fill="url(#case)" />
        <ellipse cx="42" cy="31" rx="15.5" ry="24" fill="#272d39" />
        <ellipse cx="42" cy="31" rx="13" ry="21" fill="url(#case)" stroke="#596376" strokeWidth=".65" />
        <ellipse cx="42" cy="31" rx="6.1" ry="9.7" fill="#141a24" stroke="#747d8c" strokeWidth=".65" />
        <ellipse cx="43" cy="31" rx="3.8" ry="6.2" fill="#090c10" />
        <path
          d="M34 20Q40 10 48 16M35 45Q41 53 49 45"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          opacity=".9"
        />
      </g>
    </svg>
  )
}
export function LayersArt({ level }: { level: number }) {
  const count = level + 3
  return (
    <svg viewBox="0 0 42 36" className="layer-art" fill="none" aria-hidden>
      {Array.from({ length: count }, (_, i) => {
        const y = 14 - (14 * i) / (count - 1)
        return (
          <path
            key={i}
            transform={'translate(1 ' + (y + 1) + ')'}
            d="M3 9.8 19.6 2 37 9.8Q38 10.3 37 10.9L20 19 3 11Q2 10.4 3 9.8Z"
            fill={i === count - 1 ? 'var(--cap)' : 'var(--layer)'}
            stroke="currentColor"
            strokeLinejoin="round"
            strokeWidth="1.35"
          />
        )
      })}
    </svg>
  )
}
