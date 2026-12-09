import { createFileRoute, notFound } from '@tanstack/react-router'
import { lazy } from 'react'

const AppIconExport = lazy(() => import('./-dev-app-icon').then((m) => ({ default: m.AppIconExport })))

export const Route = createFileRoute('/dev/app-icon-export')({
  beforeLoad: () => {
    if (!import.meta.env.DEV) throw notFound()
  },
  validateSearch: (s: Record<string, unknown>): { canvas: number; tile: number } => ({ canvas: Number(s.canvas) || 1024, tile: Number(s.tile) || 824 }),
  component: function Export() {
    const { canvas, tile } = Route.useSearch()
    return <AppIconExport canvas={canvas} tile={tile} />
  },
})
