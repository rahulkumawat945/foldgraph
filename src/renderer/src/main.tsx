import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { bootstrapTheme } from './lib/theme'
import './styles/tokens.css'
import './styles/app.css'

bootstrapTheme()

const container = document.getElementById('root')
if (container === null) throw new Error('FoldGraph renderer root element is missing')

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>
)
