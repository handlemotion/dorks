import { MountedDialog } from '../MountedDialog'
import { useState } from 'react'
import { SettingsCodeTextarea } from '../settings/kit/fields'
import { SettingsDialogHeader } from '../settings/kit/dialog'
import type { BuildRepo, BuildView } from '@dorks/client'
import { useDorksClient } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { DialogClose, DialogContent, DialogFooter } from '@dorks/ui/dialog'
import { Field, FieldDescription, FieldLabel } from '@dorks/ui/field'
import { Input } from '@dorks/ui/input'
import { usePending } from '../../lib/pending'

/** Edits (or removes) one of the build's repositories; they are added from the list beside the section's title. */
export function RepoDialog({ build, repo, onClose }: { build: BuildView; repo: BuildRepo; onClose: () => void }) {
  const { actions } = useDorksClient()
  const [branch, setBranch] = useState(repo.branch ?? '')
  const [script, setScript] = useState(repo.setupScript ?? '')
  const { run, pending, error } = usePending()
  const save = (repos: BuildRepo[]) =>
    run(async () => {
      await actions.updateBuild(build.id, { repos })
      onClose()
    })
  const next: BuildRepo = { repo: repo.repo, ...(branch.trim() ? { branch: branch.trim() } : {}), ...(script.trim() ? { setupScript: script } : {}) }
  return (
    <MountedDialog onClose={onClose}>
      <DialogContent>
        <form
          className="contents"
          onSubmit={(e) => {
            e.preventDefault()
            void save(build.repos.map((r) => (r.repo === repo.repo ? next : r)))
          }}
        >
          <SettingsDialogHeader title={<>Edit {repo.repo}</>} description="Cloned when the machine is built, then its setup runs inside the clone." />
          <div data-slot="dialog-body" className="flex flex-col gap-4">
            <Field>
              <FieldLabel htmlFor="repo-branch">Branch</FieldLabel>
              <Input id="repo-branch" aria-label="branch" placeholder="The default branch" value={branch} onChange={(e) => setBranch(e.target.value)} />
            </Field>
            <Field>
              <FieldLabel htmlFor="repo-setup">Setup in the clone</FieldLabel>
              <SettingsCodeTextarea id="repo-setup" aria-label="repository setup" rows={3} placeholder="pnpm install" value={script} onChange={(e) => setScript(e.target.value)} />
              <FieldDescription>Optional. Runs in the clone after the setup script.</FieldDescription>
            </Field>
            {error && (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              className="me-auto"
              disabled={pending}
              aria-label={`remove ${repo.repo}`}
              onClick={() => void save(build.repos.filter((r) => r.repo !== repo.repo))}
            >
              Remove
            </Button>
            <DialogClose render={<Button type="button" variant="outline" size="sm" />}>Cancel</DialogClose>
            <Button type="submit" size="sm" disabled={pending}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </MountedDialog>
  )
}
