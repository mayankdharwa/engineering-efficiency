"""Linear GraphQL API client."""

from __future__ import annotations

from collections.abc import Iterable
from typing import Any

import httpx

from .config import settings

VIEWER_QUERY = """
query Viewer {
  viewer {
    id
    name
    email
    organization { name }
  }
}
"""

TEAMS_QUERY = """
query Teams($after: String) {
  teams(first: 100, after: $after) {
    nodes {
      id
      key
      name
      description
      color
      issueCount
      archivedAt
      cyclesEnabled
    }
    pageInfo { hasNextPage endCursor }
  }
}
"""

# ``project.labels`` feeds the adhoc rule (a project label marks all of its
# issues adhoc). It is capped so 100 issues per page stay well inside Linear's
# query-complexity budget; a connection without ``first`` counts as 50.
_CYCLE_ISSUE_FIELDS = """
          id
          identifier
          title
          description
          priority
          estimate
          createdAt
          updatedAt
          startedAt
          completedAt
          canceledAt
          archivedAt
          state { name type }
          assignee { id name displayName }
          creator { name displayName }
          project { name labels(first: 20) { nodes { name } } }
          cycle { id name number }
          labels { nodes { name } }
          addedToCycleAt
          parent { id }
"""

CURRENT_CYCLE_ISSUES_QUERY = f"""
query TeamCurrentCycleIssues($teamId: String!, $after: String) {{
  team(id: $teamId) {{
    activeCycle {{
      id
      name
      number
      startsAt
      endsAt
      issues(first: 100, after: $after) {{
        nodes {{
{_CYCLE_ISSUE_FIELDS}
        }}
        pageInfo {{ hasNextPage endCursor }}
      }}
    }}
  }}
}}
"""

CYCLE_ISSUES_QUERY = f"""
query CycleIssues($cycleId: String!, $after: String) {{
  cycle(id: $cycleId) {{
    id
    name
    number
    startsAt
    endsAt
    issues(first: 100, after: $after) {{
      nodes {{
{_CYCLE_ISSUE_FIELDS}
      }}
      pageInfo {{ hasNextPage endCursor }}
    }}
  }}
}}
"""

TEAM_ACTIVE_CYCLE_QUERY = """
query TeamActiveCycle($teamId: String!) {
  team(id: $teamId) {
    activeCycle {
      id
      name
      number
      startsAt
      endsAt
    }
  }
}
"""

_PROJECT_NODE_FIELDS = """
        id
        name
        state
        status { id name type }
        createdAt
        startDate
        targetDate
        completedAt
        canceledAt
        archivedAt
"""

_PROJECT_HISTORY_FIELDS = """
        history(first: 50, includeArchived: true) {
          nodes { id createdAt entries }
          pageInfo { hasNextPage endCursor }
        }
"""

TEAM_PROJECTS_QUERY = f"""
query TeamProjects($teamId: String!, $after: String, $filter: ProjectFilter) {{
  team(id: $teamId) {{
    projects(first: 50, after: $after, includeArchived: false, filter: $filter) {{
      nodes {{
{_PROJECT_NODE_FIELDS}
{_PROJECT_HISTORY_FIELDS}
      }}
      pageInfo {{ hasNextPage endCursor }}
    }}
  }}
}}
"""

TEAM_PROJECTS_WITHOUT_HISTORY_QUERY = f"""
query TeamProjectsWithoutHistory($teamId: String!, $after: String, $filter: ProjectFilter) {{
  team(id: $teamId) {{
    projects(first: 100, after: $after, includeArchived: false, filter: $filter) {{
      nodes {{
{_PROJECT_NODE_FIELDS}
      }}
      pageInfo {{ hasNextPage endCursor }}
    }}
  }}
}}
"""

PROJECT_QUERY = f"""
query Project($projectId: String!) {{
  project(id: $projectId) {{
{_PROJECT_NODE_FIELDS}
{_PROJECT_HISTORY_FIELDS}
  }}
}}
"""

PROJECT_HISTORY_QUERY = """
query ProjectHistory($projectId: String!, $after: String) {
  project(id: $projectId) {
    history(first: 50, after: $after, includeArchived: true) {
      nodes { id createdAt entries }
      pageInfo { hasNextPage endCursor }
    }
  }
}
"""

PROJECT_STATUSES_QUERY = """
query ProjectStatuses($after: String) {
  projectStatuses(first: 100, after: $after) {
    nodes { id name type position archivedAt }
    pageInfo { hasNextPage endCursor }
  }
}
"""

_PROJECT_ISSUE_FIELDS = """
        id
        identifier
        title
        estimate
        createdAt
        completedAt
        canceledAt
        archivedAt
        state { name type }
        assignee { id name displayName }
        project { id name archivedAt }
        parent { id }
"""

ISSUES_ON_PROJECTS_QUERY = f"""
query IssuesOnProjects($after: String, $filter: IssueFilter) {{
  issues(first: 100, after: $after, filter: $filter) {{
    nodes {{
{_PROJECT_ISSUE_FIELDS}
    }}
    pageInfo {{ hasNextPage endCursor }}
  }}
}}
"""

# Project ids sent in one ``IssuesOnProjects`` filter.
PROJECT_ID_CHUNK = 50

PROJECT_ISSUES_QUERY = f"""
query ProjectIssues($projectId: String!, $after: String) {{
  project(id: $projectId) {{
    issues(first: 100, after: $after) {{
      nodes {{
{_PROJECT_ISSUE_FIELDS}
      }}
      pageInfo {{ hasNextPage endCursor }}
    }}
  }}
}}
"""

TEAM_MEMBERS_QUERY = """
query TeamMembers($teamId: String!, $after: String) {
  team(id: $teamId) {
    members(first: 100, after: $after) {
      nodes {
        id
        name
        displayName
        email
        avatarUrl
        active
        isAssignable
      }
      pageInfo { hasNextPage endCursor }
    }
  }
}
"""


class LinearError(RuntimeError):
    """Raised when the Linear API returns an error."""


class LinearClient:
    def __init__(self, api_key: str) -> None:
        self._client = httpx.Client(
            base_url=settings.linear_api_url,
            headers={
                # Linear personal API keys are passed verbatim (no "Bearer").
                "Authorization": api_key,
                "Content-Type": "application/json",
            },
            timeout=30.0,
        )

    def close(self) -> None:
        self._client.close()

    def __enter__(self) -> LinearClient:
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()

    def _post(self, query: str, variables: dict[str, Any]) -> dict[str, Any]:
        try:
            response = self._client.post("", json={"query": query, "variables": variables})
        except httpx.HTTPError as exc:  # network-level failure
            raise LinearError(f"Could not reach Linear: {exc}") from exc

        if response.status_code == 401:
            raise LinearError("Linear rejected the API key (401 Unauthorized).")
        if response.status_code >= 400:
            raise LinearError(f"Linear API error {response.status_code}: {response.text[:300]}")

        payload = response.json()
        if payload.get("errors"):
            messages = "; ".join(e.get("message", "unknown error") for e in payload["errors"])
            raise LinearError(messages)
        return payload.get("data") or {}

    def viewer(self) -> dict[str, Any]:
        return self._post(VIEWER_QUERY, {}).get("viewer") or {}

    def teams(self) -> list[dict[str, Any]]:
        teams: list[dict[str, Any]] = []
        after: str | None = None
        while True:
            data = self._post(TEAMS_QUERY, {"after": after})
            connection = data.get("teams") or {}
            teams.extend(connection.get("nodes") or [])
            page = connection.get("pageInfo") or {}
            if not page.get("hasNextPage"):
                return teams
            after = page.get("endCursor")

    def current_cycle_issues(
        self, team_linear_id: str
    ) -> tuple[dict[str, Any] | None, list[dict[str, Any]]]:
        """Return the team's active cycle and all of its issues.

        Returns ``(None, [])`` when the team has no active cycle.
        """
        issues: list[dict[str, Any]] = []
        cycle: dict[str, Any] | None = None
        after: str | None = None

        while True:
            data = self._post(
                CURRENT_CYCLE_ISSUES_QUERY,
                {"teamId": team_linear_id, "after": after},
            )
            team = data.get("team") or {}
            active_cycle = team.get("activeCycle")
            if active_cycle is None:
                return None, []

            if cycle is None:
                cycle = {
                    key: active_cycle.get(key)
                    for key in ("id", "name", "number", "startsAt", "endsAt")
                }

            connection = active_cycle.get("issues") or {}
            issues.extend(connection.get("nodes") or [])
            page = connection.get("pageInfo") or {}
            if not page.get("hasNextPage"):
                return cycle, issues
            after = page.get("endCursor")

    def active_cycle(self, team_linear_id: str) -> dict[str, Any] | None:
        """Return the team's active cycle metadata, or ``None`` if there isn't one."""
        data = self._post(TEAM_ACTIVE_CYCLE_QUERY, {"teamId": team_linear_id})
        team = data.get("team") or {}
        active = team.get("activeCycle")
        if active is None:
            return None
        return {
            key: active.get(key)
            for key in ("id", "name", "number", "startsAt", "endsAt")
        }

    def cycle_issues(
        self, cycle_linear_id: str
    ) -> tuple[dict[str, Any] | None, list[dict[str, Any]]]:
        """Return a cycle and all of its issues by Linear cycle id.

        Returns ``(None, [])`` when the cycle does not exist.
        """
        issues: list[dict[str, Any]] = []
        cycle: dict[str, Any] | None = None
        after: str | None = None

        while True:
            data = self._post(
                CYCLE_ISSUES_QUERY,
                {"cycleId": cycle_linear_id, "after": after},
            )
            remote = data.get("cycle")
            if remote is None:
                return None, []

            if cycle is None:
                cycle = {
                    key: remote.get(key)
                    for key in ("id", "name", "number", "startsAt", "endsAt")
                }

            connection = remote.get("issues") or {}
            issues.extend(connection.get("nodes") or [])
            page = connection.get("pageInfo") or {}
            if not page.get("hasNextPage"):
                return cycle, issues
            after = page.get("endCursor")

    def team_members(self, team_linear_id: str) -> list[dict[str, Any]]:
        """Return every member of a team (active only)."""
        members: list[dict[str, Any]] = []
        after: str | None = None
        while True:
            data = self._post(TEAM_MEMBERS_QUERY, {"teamId": team_linear_id, "after": after})
            team = data.get("team") or {}
            connection = team.get("members") or {}
            members.extend(connection.get("nodes") or [])
            page = connection.get("pageInfo") or {}
            if not page.get("hasNextPage"):
                return members
            after = page.get("endCursor")

    def team_project_summaries(self, team_linear_id: str) -> list[dict[str, Any]]:
        """Return every non-archived project, without activity history."""
        return self._team_project_pages(
            team_linear_id, TEAM_PROJECTS_WITHOUT_HISTORY_QUERY, None
        )

    def project_statuses(self) -> list[dict[str, Any]]:
        """Return the workspace's project statuses (id, name, type, position)."""
        statuses: list[dict[str, Any]] = []
        after: str | None = None
        seen_cursors: set[str] = set()
        while True:
            data = self._post(PROJECT_STATUSES_QUERY, {"after": after})
            connection = data.get("projectStatuses") or {}
            statuses.extend(connection.get("nodes") or [])
            page = connection.get("pageInfo") or {}
            after = page.get("endCursor")
            if not page.get("hasNextPage") or not after or after in seen_cursors:
                return statuses
            seen_cursors.add(after)

    def team_projects(
        self, team_linear_id: str, status_ids: Iterable[str]
    ) -> list[dict[str, Any]]:
        """Return the team's projects in ``status_ids``, including activity.

        Other statuses are omitted so their activity logs are not downloaded
        on every refresh. History is nested in the project query. When Linear
        rejects that query as too complex, projects are loaded first and each
        history connection is fetched on its own.
        """
        project_filter = project_status_filter(status_ids)
        if project_filter is None:
            return []
        try:
            return self._team_project_pages(
                team_linear_id, TEAM_PROJECTS_QUERY, project_filter
            )
        except LinearError as exc:
            if not _is_complexity_error(exc):
                raise
        projects = self._team_project_pages(
            team_linear_id,
            TEAM_PROJECTS_WITHOUT_HISTORY_QUERY,
            project_filter,
        )
        for project in projects:
            project_id = project.get("id")
            if not project_id:
                continue
            project["history"] = self.project_history(project_id, None)
        return projects

    def project(self, project_linear_id: str) -> dict[str, Any] | None:
        """Return one project, including the first page of its activity log."""
        data = self._post(PROJECT_QUERY, {"projectId": project_linear_id})
        project = data.get("project")
        if not isinstance(project, dict):
            return None
        return project

    def project_history(
        self, project_linear_id: str, after: str | None = None
    ) -> dict[str, Any]:
        """Return one page of a project's activity log."""
        data = self._post(
            PROJECT_HISTORY_QUERY,
            {"projectId": project_linear_id, "after": after},
        )
        project = data.get("project") or {}
        return project.get("history") or {}

    def _team_project_pages(
        self,
        team_linear_id: str,
        query: str,
        project_filter: dict[str, Any] | None,
    ) -> list[dict[str, Any]]:
        projects: list[dict[str, Any]] = []
        after: str | None = None
        while True:
            data = self._post(
                query,
                {"teamId": team_linear_id, "after": after, "filter": project_filter},
            )
            team = data.get("team") or {}
            connection = team.get("projects") or {}
            projects.extend(connection.get("nodes") or [])
            page = connection.get("pageInfo") or {}
            if not page.get("hasNextPage"):
                return projects
            after = page.get("endCursor")

    def issues_on_projects(self, project_ids: Iterable[str]) -> list[dict[str, Any]]:
        """Return every issue on ``project_ids``, whichever team owns it.

        One workspace-wide query filtered by project replaces a request per
        project. It keeps issues assigned to someone on another team, which
        Linear files under that team and ``team.issues`` would drop.
        """
        ids = sorted({project_id for project_id in project_ids if project_id})
        issues: list[dict[str, Any]] = []
        seen: set[str] = set()
        for start in range(0, len(ids), PROJECT_ID_CHUNK):
            chunk = ids[start : start + PROJECT_ID_CHUNK]
            for issue in self._issue_pages(
                ISSUES_ON_PROJECTS_QUERY,
                {"filter": {"project": {"id": {"in": chunk}}}},
                None,
            ):
                issue_id = issue.get("id")
                if issue_id and issue_id in seen:
                    continue
                if issue_id:
                    seen.add(issue_id)
                issues.append(issue)
        return issues

    def project_issues(self, project_linear_id: str) -> list[dict[str, Any]]:
        """Return every issue on a project, including other teams' issues.

        Linear keeps an issue on the assignee's team. ``team.issues`` therefore
        drops project work assigned to someone on a different team, while the
        project itself still lists it.
        """
        return self._issue_pages(
            PROJECT_ISSUES_QUERY, {"projectId": project_linear_id}, "project"
        )

    def _issue_pages(
        self, query: str, variables: dict[str, Any], root_key: str | None
    ) -> list[dict[str, Any]]:
        """Follow ``issues`` pages under ``data[root_key]``, or at the top level."""
        issues: list[dict[str, Any]] = []
        after: str | None = None
        seen_cursors: set[str] = set()
        while True:
            data = self._post(query, {**variables, "after": after})
            root = data if root_key is None else data.get(root_key) or {}
            connection = root.get("issues") or {}
            issues.extend(connection.get("nodes") or [])
            page = connection.get("pageInfo") or {}
            if not page.get("hasNextPage"):
                return issues
            after = page.get("endCursor")
            if not after or after in seen_cursors:
                return issues
            seen_cursors.add(after)


def _is_complexity_error(exc: LinearError) -> bool:
    """True when Linear rejected a query for exceeding its complexity budget."""
    return "complex" in str(exc).lower()


def project_status_filter(status_ids: Iterable[str]) -> dict[str, Any] | None:
    """A ``ProjectFilter`` matching any of ``status_ids``; ``None`` when empty."""
    ids = sorted({status_id for status_id in status_ids if status_id})
    if not ids:
        return None
    return {"status": {"id": {"in": ids}}}
