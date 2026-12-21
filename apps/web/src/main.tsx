import { createRoot } from 'react-dom/client'
import '@fontsource-variable/geist'
import './styles.css'
import './themes.css'
import App from './App'
import { desktop } from './desktop'
createRoot(document.getElementById('root')!).render(<App />)

// The desktop app reads its files from disk, so it needs no offline cache.
if (import.meta.env.PROD && !desktop && 'serviceWorker' in navigator) {
  navigator.serviceWorker
    .register('/sw.js')
    .catch((error) => console.warn('Offline cache unavailable', error))
}
