import { skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { RefreshCwIcon } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { api } from '../api'
import { NoTeamsCard } from '../components/NoTeamsCard'
import { PersonLoadSection } from '../components/PersonLoadSection'
import { ProjectDetailCard } from '../components/ProjectDetailCard'
import { ProjectDetailsSection } from '../components/ProjectDetailsSection'
import {
  ProjectFlowTableSection,
  ProjectFlowTimelineSection,
} from '../components/ProjectFlowSection'
import { ProjectFlowStats } from '../components/ProjectFlowStats'
import { ProjectRangeSelect } from '../components/ProjectRangeSelect'
import { ProjectStageFilter } from '../components/ProjectStageFilter'
import { ProjectWaitingSection } from '../components/ProjectWaitingSection'
import { TeamPicker } from '../components/TeamPicker'
import { useCanRefresh } from '../hooks/useAuth'
import { useSelectedTeam } from '../hooks/useSelectedTeam'
import { formatRelative } from '../lib/format'
import { flowSummaries } from '../lib/projectFlow'
import { notifySuccess } from '../lib/notify'
import { DEFAULT_PROJECT_RANGE_MONTHS, type ProjectRangeMonths } from '../lib/projectRange'
import { DEFAULT_STAGE_FILTER, filterProjectsByStage } from '../lib/projectState'
import { invalidateTeamData, queryKeys } from '../lib/queryKeys'
import type { Scope } from '../lib/scope'
import type { ProjectOut } from '../types'

function NoProjectsCard() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>No projects in this range</CardTitle>
        <CardDescription>
          Choose a longer range, or refresh this team to load its projects.
        </CardDescription>
      </CardHeader>
    </Card>
  )
}

export function ProjectsPage() {
  const queryClient = useQueryClient()
  const canRefresh = useCanRefresh()
  const {
    teamsQuery,
    teams,
    teamId: selectedTeamId,
    setTeamId: setSelectedTeamId,
    selectedTeam,
  } = useSelectedTeam()
  const [selectedProjectId, setSelectedProjectId] = useState<number | null>(null)
  const [selectedStages, setSelectedStages] = useState<Set<string>>(
    () => new Set(DEFAULT_STAGE_FILTER),
  )
  const [completedWithinMonths, setCompletedWithinMonths] = useState<ProjectRangeMonths>(
    DEFAULT_PROJECT_RANGE_MONTHS,
  )

  const projectsQuery = useQuery({
    queryKey: queryKeys.projects(selectedTeamId, completedWithinMonths),
    queryFn:
      selectedTeamId === null
        ? skipToken
        : () => api.listProjects(selectedTeamId, completedWithinMonths),
  })
  const scope: Scope | null = selectedTeamId === null ? null : { teamId: selectedTeamId }
  const projects = projectsQuery.data ?? []

  const visibleProjects = useMemo(
    () => filterProjectsByStage(projects, selectedStages),
    [projects, selectedStages],
  )
  const summaries = useMemo(() => flowSummaries(projects), [projects])
  // Fixed per load so every flow figure on the page is measured from one moment.
  const now = useMemo(() => Date.now(), [projects])
  const selectedProject = projects.find((project) => project.id === selectedProjectId) ?? null
  const toggleSelected = (project: ProjectOut) =>
    setSelectedProjectId((current) => (current === project.id ? null : project.id))

  const refreshMutation = useMutation({
    mutationFn: (teamId: number) => api.refreshProjects(teamId),
    onSuccess: (result, teamId) => {
      notifySuccess(result.message ?? `Synced ${result.projects_synced} project(s).`)
      invalidateTeamData(queryClient, teamId)
      queryClient.invalidateQueries({ queryKey: queryKeys.projectStages })
    },
  })
  const excludeMutation = useMutation({
    mutationFn: ({ teamId, project }: { teamId: number; project: ProjectOut }) =>
      api.updateProject(teamId, project.id, { excluded: !project.excluded }),
    onSuccess: (updated, { teamId }) => {
      notifySuccess(updated.excluded ? 'Project excluded.' : 'Project included.')
      queryClient.invalidateQueries({ queryKey: queryKeys.projects(teamId) })
    },
  })
  const syncProjectMutation = useMutation({
    mutationFn: ({ teamId, projectId }: { teamId: number; projectId: number }) =>
      api.refreshProject(teamId, projectId),
    onSuccess: (result, { teamId }) => {
      notifySuccess(result.message ?? 'Project synced.')
      invalidateTeamData(queryClient, teamId)
    },
  })

  useEffect(() => {
    setSelectedProjectId(null)
  }, [selectedTeamId])

  const lastSynced = projects.reduce<string | null>((latest, project) => {
    if (!project.last_synced_at) return latest
    if (!latest || project.last_synced_at > latest) return project.last_synced_at
    return latest
  }, null)

  const onToggleExcluded = (project: ProjectOut) => {
    if (selectedTeamId === null) return
    excludeMutation.mutate({ teamId: selectedTeamId, project })
  }
  const onSyncProject = canRefresh
    ? (project: ProjectOut) => {
        if (selectedTeamId === null) return
        syncProjectMutation.mutate({ teamId: selectedTeamId, projectId: project.id })
      }
    : undefined

  return (
    <div className="flex flex-col gap-6">
      {teamsQuery.isLoading ? (
        <Skeleton className="h-24 w-full" />
      ) : teams.length === 0 ? (
        <NoTeamsCard />
      ) : (
        <>
          <div className="flex flex-wrap items-start gap-4">
            <div className="w-64 shrink-0 sm:w-72">
              <TeamPicker
                teams={teams}
                value={selectedTeamId}
                onChange={setSelectedTeamId}
                id="project-team-select"
                aria-label="Team"
              />
              {selectedTeam && (
                <p className="mt-2 text-xs text-muted-foreground">
                  {lastSynced
                    ? `Projects synced ${formatRelative(lastSynced)}`
                    : 'Projects have not been synced yet'}
                  {' · issues and stage history sync from PRD Drafted onwards'}
                </p>
              )}
            </div>
            <ProjectRangeSelect
              value={completedWithinMonths}
              onChange={setCompletedWithinMonths}
            />
            <div className="w-60 shrink-0">
              <ProjectStageFilter selected={selectedStages} onChange={setSelectedStages} />
            </div>
            <Button
              type="button"
              disabled={selectedTeamId === null || refreshMutation.isPending || !canRefresh}
              onClick={() => selectedTeamId !== null && refreshMutation.mutate(selectedTeamId)}
              title={canRefresh ? undefined : 'Managers and admins can refresh'}
            >
              <RefreshCwIcon className={refreshMutation.isPending ? 'animate-spin' : undefined} />
              {refreshMutation.isPending ? 'Refreshing…' : 'Refresh'}
            </Button>
          </div>

          {projectsQuery.isLoading ? (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {Array.from({ length: 7 }).map((_, index) => (
                <Skeleton key={index} className="h-24 w-full" />
              ))}
            </div>
          ) : projectsQuery.isError ? (
            <p className="text-sm text-destructive">{projectsQuery.error.message}</p>
          ) : projects.length === 0 ? (
            <NoProjectsCard />
          ) : (
            <>
              <ProjectFlowStats summaries={summaries} />
              <ProjectWaitingSection
                projects={projects}
                now={now}
                selectedProjectId={selectedProjectId}
                onSelect={toggleSelected}
              />
              <ProjectDetailsSection
                projects={visibleProjects}
                selectedProjectId={selectedProjectId}
                onSelect={toggleSelected}
                onToggleExcluded={onToggleExcluded}
                onSyncProject={onSyncProject}
              />
              <ProjectFlowTimelineSection
                projects={visibleProjects}
                now={now}
                onSelect={toggleSelected}
              />
              <ProjectFlowTableSection
                projects={visibleProjects}
                summaries={summaries}
                selectedProjectId={selectedProjectId}
                onSelect={toggleSelected}
              />
              <PersonLoadSection projects={projects} scope={scope} />
              {selectedProject && <ProjectDetailCard project={selectedProject} />}
            </>
          )}
        </>
      )}
    </div>
  )
}
