import { useTheme } from "next-themes"
import { Toaster as Sonner, type ToasterProps } from "sonner"
import { Loader2Icon } from "lucide-react"

/**
 * A toast's kind as a filled shape: Lucide's circle, triangle and octagon filled with the kind's colour (the toast sets it as
 * `color`), the mark inside cut out in the toast's own surface.
 */
function FilledIcon({ shape, mark }: { shape: React.ReactNode; mark: string[] }) {
  return (
    <svg viewBox="0 0 24 24" className="size-4" fill="none" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <g fill="currentColor" stroke="currentColor">{shape}</g>
      <g stroke="var(--surface)">
        {mark.map((d) => (
          <path key={d} d={d} />
        ))}
      </g>
    </svg>
  )
}

const CIRCLE = <circle cx="12" cy="12" r="10" />

const Toaster = ({ ...props }: ToasterProps) => {
  const { theme = "system" } = useTheme()

  return (
    <Sonner
      theme={theme as ToasterProps["theme"]}
      className="toaster group"
      icons={{
        success: <FilledIcon shape={CIRCLE} mark={["m16 9-5.5 5.5L8 12"]} />,
        info: <FilledIcon shape={CIRCLE} mark={["M12 16v-4", "M12 8h.01"]} />,
        warning: (
          <FilledIcon
            shape={<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" />}
            mark={["M12 9v4", "M12 17h.01"]}
          />
        ),
        error: (
          <FilledIcon
            shape={<path d="M2.586 16.726A2 2 0 0 1 2 15.312V8.688a2 2 0 0 1 .586-1.414l4.688-4.688A2 2 0 0 1 8.688 2h6.624a2 2 0 0 1 1.414.586l4.688 4.688A2 2 0 0 1 22 8.688v6.624a2 2 0 0 1-.586 1.414l-4.688 4.688a2 2 0 0 1-1.414.586H8.688a2 2 0 0 1-1.414-.586z" />}
            mark={["m15 9-6 6", "m9 9 6 6"]}
          />
        ),
        loading: (
          <Loader2Icon className="size-4 animate-spin" />
        ),
      }}
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--border-radius": "var(--radius)",
        } as React.CSSProperties
      }
      toastOptions={{
        classNames: {
          toast: "cn-toast",
        },
      }}
      {...props}
    />
  )
}

export { Toaster }
