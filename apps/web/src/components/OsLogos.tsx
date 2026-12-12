import { siApple, siUbuntu } from 'simple-icons'
import { cn } from '@dorks/ui/cn'

/**
 * The Ubuntu (Circle of Friends) and Apple marks from simple-icons, drawn like a Lucide icon so they drop in wherever one goes: a 24-unit box with
 * the same 2-unit inset Lucide's strokes leave, filled in `currentColor`, sized by the surrounding `size-*` rules (16px in menus,
 * whole pixels, so they stay sharp). The Ubuntu mark keeps its brand orange; Apple follows the text colour. Where a new session runs (LocationMenu), Mac Workers in Settings and the usage menu use them.
 */
function brandMark(path: string, name: string, color = 'currentColor') {
  function Mark({ className, ...props }: React.SVGProps<SVGSVGElement>) {
    return (
      <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="-2 -2 28 28" fill={color} aria-hidden data-mark={name} className={cn('shrink-0', className)} {...props}>
        <path d={path} />
      </svg>
    )
  }
  Mark.displayName = `${name}Logo`
  return Mark
}

export const UbuntuLogo = brandMark(siUbuntu.path, 'Ubuntu', `#${siUbuntu.hex}`)
export const AppleLogo = brandMark(siApple.path, 'Apple')
