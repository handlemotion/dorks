import { renderSVG } from 'uqr'

/** A QR code to scan with a phone: 176px, black on white in both themes so every camera reads it. */
export function SettingsQrCode({ value, testId }: { value: string; testId?: string }) {
  const svg = renderSVG(value, { border: 1, whiteColor: '#ffffff', blackColor: '#000000' })
  return <div className="size-44 overflow-hidden rounded-md [&>svg]:size-full" data-testid={testId} dangerouslySetInnerHTML={{ __html: svg }} />
}
