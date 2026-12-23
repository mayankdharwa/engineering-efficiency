import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import type { ProjectOut } from '../types'
import { ProjectsTable } from './ProjectsTable'

interface ProjectDetailsSectionProps {
  /** The projects to list (already filtered by the caller). */
  projects: ProjectOut[]
  selectedProjectId: number | null
  onSelect: (project: ProjectOut) => void
  onToggleExcluded: (project: ProjectOut) => void
  onSyncProject?: (project: ProjectOut) => void
}

/** Project table for the page's stage filter. */
export function ProjectDetailsSection({
  projects,
  selectedProjectId,
  onSelect,
  onToggleExcluded,
  onSyncProject,
}: ProjectDetailsSectionProps) {
  return (
    <Card>
      <CardHeader className="border-b">
        <CardTitle>Project details</CardTitle>
        <CardDescription>
          Product Start is the start of lead time. Eng Start is the latest move into Engineering
          Planning (or the first into Dev In Progress if it skipped that), QA Start the first move
          into Ready for QA, and Done when the project was completed. Progress is done points.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ProjectsTable
          projects={projects}
          selectedProjectId={selectedProjectId}
          onSelect={onSelect}
          onToggleExcluded={onToggleExcluded}
          onSyncProject={onSyncProject}
          emptyMessage={
            projects.length === 0 ? 'No projects match the stage filter.' : undefined
          }
        />
      </CardContent>
    </Card>
  )
}
