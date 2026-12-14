import { DorkFace, parseFaceCode, type FaceTraits } from '#/components/DorkFace'
import type { DorkIconState } from '#/components/DorkIcon'

/** Faces that between them draw every kind of line: smiles, a grin, an open mouth, a frown, both kinds of glasses, closed eyes. */
const FACES: { code: string; state?: DorkIconState }[] = [
  { code: 'S-012-H' },
  { code: 'V-122-F' },
  { code: 'L-232-C' },
  { code: 'I-212-D' },
  { code: 'C-023-O' },
  { code: 'M-022-S' },
  { code: 'V-042-H' },
  { code: 'I-022-H', state: 'error' },
  { code: 'I-022-H', state: 'asleep' },
]

const SIZES = [16, 24, 32, 64]

/**
 * Dev sheet of the face's line weight (`/#/dev/face-lines`): every kind of face line on the ball and bare (a worker), at 16, 24, 32 and
 * 64px, in light and dark. The mouth, lenses and closed eyes should read as one weight in every face and at every size.
 */
export function FaceLines() {
  return (
    <div className="flex min-h-screen">
      {(['light', 'dark'] as const).map((theme) => (
        <div key={theme} className={`${theme} flex-1 bg-background p-6 text-foreground`}>
          <div className="mb-3 grid grid-cols-[64px_repeat(2,1fr)] gap-x-6 text-xs font-medium text-muted-foreground">
            <span className="capitalize">{theme}</span>
            <span>On the ball · {SIZES.join(' / ')}</span>
            <span>Worker · {SIZES.join(' / ')}</span>
          </div>
          <div className="flex flex-col gap-2">
            {FACES.map(({ code, state = 'awake' }) => {
              const traits = parseFaceCode(code) as FaceTraits
              return (
                <div key={code + state} className="grid grid-cols-[64px_repeat(2,1fr)] items-center gap-x-6">
                  <span className="font-mono text-[11px] text-muted-foreground">
                    {code}
                    {state === 'awake' ? '' : ` ${state}`}
                  </span>
                  {(['ball', 'none'] as const).map((fill) => (
                    <div key={fill} className="flex items-center gap-3">
                      {SIZES.map((size) => (
                        <DorkFace key={size} asleep state={state} seed={code} traits={traits} fill={fill} size={size} />
                      ))}
                    </div>
                  ))}
                </div>
              )
            })}
          </div>
        </div>
      ))}
    </div>
  )
}
