import { createFileRoute, notFound } from '@tanstack/react-router'
import { lazy } from 'react'

const AppIconExport = lazy(() => import('./-dev-app-icon').then((m) => ({ default: m.AppIconExport })))

export const Route = createFileRoute('/dev/app-icon-export')({
  beforeLoad: () => {
    if (!import.meta.env.DEV) throw notFound()
  },
  validateSearch: (s: Record<string, unknown>): { canvas: number; tile: number; square?: boolean; gray?: boolean; favicon?: boolean } => ({
    canvas: Number(s.canvas) || 1024,
    tile: Number(s.tile) || 824,
    ...(String(s.square) === '1' || s.square === true ? { square: true } : {}),
    ...(String(s.gray) === '1' || s.gray === true ? { gray: true } : {}),
    ...(String(s.favicon) === '1' || s.favicon === true ? { favicon: true } : {}),
  }),
  component: function Export() {
    const { canvas, tile, square, gray, favicon } = Route.useSearch()
    return <AppIconExport canvas={canvas} tile={tile} square={square} gray={gray} favicon={favicon} />
  },
})
