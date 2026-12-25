import type { Metadata, Viewport } from 'next'
import '@fontsource-variable/archivo/wdth.css'
import '@fontsource-variable/figtree/wght.css'
import './globals.css'

export const metadata: Metadata = { title: 'hellsdj', description: "Pick a BPM." }
export const viewport: Viewport = { themeColor: '#0b090a' }

export default function Layout({ children }: { children: React.ReactNode }) {
  return <html lang="en"><body>{children}</body></html>
}
