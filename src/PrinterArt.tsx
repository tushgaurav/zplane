import { SlidersHorizontal } from 'lucide-react'
import { PrinterArt as Ender } from './controls'
import type { Printer } from './printers'

export function BrandLogo({ brand }: { brand: Printer['brand'] }) {
  if (!brand) return null
  const id = brand === 'Creality' ? 'creality' : 'bambu-lab'
  return <img className={'brand-logo ' + id} src={'/brands/' + id + '.svg'} alt={brand} />
}

export function PrinterArt({ frame }: { frame: Printer['frame'] }) {
  if (frame === 'ender') return <Ender />
  if (frame === 'custom') return <SlidersHorizontal className="printer-art custom-printer" />
  const mini = frame === 'mini'
  const enclosed = frame === 'enclosed'
  return (
    <svg className="printer-art" viewBox="0 0 62 62" aria-hidden>
      <ellipse cx="31" cy="52" rx="27" ry="6" fill="#273b571c" />
      {frame === 'box' || enclosed ? (
        <>
          <path d="M6 10 23 4l33 4-17 7Z" fill="#8a939e" />
          <path d="M12 10 24 6l25 3-11 4Z" fill={enclosed ? '#313c47' : 'var(--field)'} />
          <path d="M23 6v36L8 49M53 9v36L39 54" stroke="#4b535f" strokeWidth="4" fill="none" />
          <path d="M9 36 25 29l28 3-16 8Z" fill="#858996" />
          <path d="M9 36 37 40 53 32v3L37 43 9 39Z" fill="#232839" />
          <path d="M8 18 40 21v3L8 21Z" fill="#454d5a" />
          <path d="M19 17 29 18v9l-10-1Z" fill="#222833" />
          <circle cx="24" cy="22" r="3" fill="#454f5b" />
          <path d="m22 26 4 .5-2 3Z" fill="#f9963e" />
          {enclosed && (
            <>
              <path d="M8 12 39 15v38L8 49Z" fill="#243044" opacity=".75" />
              <path d="M39 15 55 9v37L39 54Z" fill="#242c36" opacity=".93" />
              <path d="m11 14 15 1-15 21ZM15 46l21-27v8L23 48Z" fill="#cdf1ff" opacity=".13" />
            </>
          )}
          <path d="M6 10 39 14V58L6 53ZM10 15v31l25 4V18Z" fillRule="evenodd" fill="#303843" />
          <path d="M39 14 56 8v41l-17 9Zm3 3v34l11-6V13Z" fillRule="evenodd" fill="#191f29" />
          <path d="M7 11 38 15v42" fill="none" stroke="#707986" />
          <path d="M22 46 35 48l-1 8-14-2Z" fill="#181f25" />
          <path d="M23 47 34 49l-1 5-11-1Z" fill="#6393c1" />
          {enclosed && <path d="M32 30v9" stroke="#b8c1cb" strokeWidth="2" />}
        </>
      ) : (
        <>
          <path d="M6 44 22 36l33 4 1 7-17 10-32-5Z" fill="#666f79" />
          <path d="M6 43 38 47l17-8v7L38 55 6 51Z" fill="#b8c1c6" />
          <path d="M7 43 22 35l33 4-17 9Z" fill="#e4e6ea" />
          {!mini && (
            <>
              <path d="M15 39V9l34 4v29" fill="none" stroke="#8f979f" strokeWidth="5" />
              <path d="M14 39V8l34 4v30" fill="none" stroke="#d7dbe0" strokeWidth="4" />
            </>
          )}
          <path d="M45 10 51 8v33l-6 3Z" fill="#808892" />
          <path d="M43 10 48 11v32l-5-1Z" fill="#d2d8dd" />
          <path d="M45 11v30" stroke="#3e454d" strokeWidth="1.2" />
          <path d="M7 39 22 32l31 4-15 8Z" fill="#4a5058" />
          <path d="M8 39 23 33l27 3-13 7Z" fill="#888170" />
          <path d="M10 21 48 25v5L10 26Z" fill="#393e48" />
          <path d="M10 22 48 26" stroke="#939ba5" strokeWidth="1.5" />
          <path d="M44 18C48 0 21 0 24 23" stroke="#687381" strokeWidth="1.4" fill="none" />
          <rect x="19" y="19" width="13" height="14" rx="2" fill="#a7aeb6" />
          <rect x="18" y="18" width="12" height="13" rx="2" fill="#e9ebed" />
          <circle cx="24" cy="25" r="3.4" fill="#353c44" />
          <circle cx="24" cy="25" r="1.6" fill="#848b90" />
          <path d="M22 32h5l-2 3Z" fill="#dc873c" />
          <path d="M43 46l13-5 4 8-13 6Z" fill="#d7dce1" />
          <path d="M45 47l10-4 3 5-10 5Z" fill="#2c4251" />
          <path d="M48 47.5 54 45" stroke="#76ddac" />
        </>
      )}
    </svg>
  )
}
