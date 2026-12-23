import type { SVGProps } from 'react'
import { siUbuntu } from 'simple-icons'
import { AppleIcon } from '@dorks/ui/icons'
import { cn } from '@dorks/ui/cn'

/**
 * Where a session runs (LocationMenu, Mac Workers in Settings, the usage menu): Apple's mark is Central's. Central has no Ubuntu mark, so the
 * Circle of Friends is the brand's own from simple-icons, in its orange, with an icon's 2-unit inset so it drops in wherever one goes.
 */
export function UbuntuLogo({ className, ...props }: SVGProps<SVGSVGElement>) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="-2 -2 28 28" fill={`#${siUbuntu.hex}`} aria-hidden data-mark="Ubuntu" className={cn('shrink-0', className)} {...props}>
      <path d={siUbuntu.path} />
    </svg>
  )
}

export const AppleLogo = AppleIcon
