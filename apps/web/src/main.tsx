import { createRoot } from 'react-dom/client'
import '@fontsource-variable/geist'
import './styles.css'
import './themes.css'
import App from './App'
createRoot(document.getElementById('root')!).render(<App />)

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker
    .register('/sw.js')
    .catch((error) => console.warn('Offline cache unavailable', error))
}
