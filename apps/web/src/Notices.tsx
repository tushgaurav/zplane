// The licenses of what Zplane is built from, in the desktop app. The website opens the same
// file in a browser tab; the app has no tab to open it in.
import { useEffect, useState } from 'react'
import { Dialog } from './controls'

export function Notices({ close }: { close: () => void }) {
  const [text, setText] = useState<string>()
  useEffect(() => {
    let gone = false
    fetch('/notices.txt')
      .then((response) =>
        response.ok ? response.text() : Promise.reject(new Error(String(response.status))),
      )
      .then(
        (notices) => gone || setText(notices),
        () => gone || setText('The notices could not be loaded.'),
      )
    return () => {
      gone = true
    }
  }, [])
  return (
    <Dialog title="Third-Party Notices" close={close} wide>
      <pre className="notices" tabIndex={0} aria-busy={text === undefined}>
        {text ?? 'Loading…'}
      </pre>
    </Dialog>
  )
}
