import { X } from 'lucide-react'
import { desktop } from '../desktop'

/** The app's toast. In the desktop app a toast about a saved file offers to show it. */
export function Toast({ text, reveal, close }: { text: string; reveal?: string; close: () => void }) {
  if (!reveal || !desktop) {
    return (
      <button className="toast" role="status" onClick={close}>
        {text}
        <X />
      </button>
    )
  }
  const files = desktop.files
  return (
    <div className="toast toast-actions" role="status">
      <span>{text}</span>
      <button
        className="toast-action"
        onClick={() => {
          files.reveal(reveal)
          close()
        }}
      >
        {desktop.app.platform === 'darwin' ? 'Show in Finder' : 'Show in Folder'}
      </button>
      <button className="toast-close" aria-label="Dismiss" onClick={close}>
        <X />
      </button>
    </div>
  )
}
