import '@fontsource-variable/manrope'
import '@fontsource/jetbrains-mono/400.css'
import '@fontsource/jetbrains-mono/600.css'
import '@xterm/xterm/css/xterm.css'
import './styles/global.css'
import { createRoot } from 'react-dom/client'
import App from './App'
import { connect } from './lib/socket'

connect()
createRoot(document.getElementById('root')!).render(<App />)
