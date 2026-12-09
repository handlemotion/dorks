import { Link } from '@tanstack/react-router'
import type { BuildView } from '@dorks/client'
import { Button } from '@dorks/ui/button'
import { SettingsEmptyState } from '../settings/kit/empty'
import { PageHeader } from '../PageHeader'
import { BuildCrumb } from './shared'
import { DraftReview } from './DraftReview'

export function ReviewPage({ build, draftId }: { build: BuildView; draftId: string }) {
  const draft = build.drafts.find((d) => d.id === draftId)
  if (!draft || (draft.status !== 'submitted' && draft.status !== 'editing'))
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <PageHeader parent={<BuildCrumb build={build} />} title="Change" />
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">
          <SettingsEmptyState figure="exploded" title="This change is no longer waiting" description={draft ? `It was ${draft.status}.` : undefined}>
            <Button size="sm" variant="outline" nativeButton={false} render={<Link to="/settings/builds" search={{ build: build.id }} />}>
              Back to {build.name}
            </Button>
          </SettingsEmptyState>
        </div>
      </div>
    )
  return <DraftReview build={build} draft={draft} />
}
