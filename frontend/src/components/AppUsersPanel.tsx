import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type FormEvent, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { api } from '../api'
import { notifySuccess } from '../lib/notify'
import { queryKeys } from '../lib/queryKeys'
import type { UserOut, UserRole } from '../types'
import { ConfirmDialog } from './ConfirmDialog'
import { OptionSelect } from './OptionSelect'
import { QueryPanelBody } from './QueryPanelBody'

const ROLES: { value: UserRole; label: string }[] = [
  { value: 'admin', label: 'Admin' },
  { value: 'manager', label: 'Manager' },
  { value: 'reader', label: 'Reader' },
]

function roleLabel(role: UserRole): string {
  if (role === 'admin') return 'Admin'
  if (role === 'manager') return 'Manager'
  return 'Reader'
}

export function AppUsersPanel() {
  const queryClient = useQueryClient()
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<UserRole>('reader')
  const [pendingDelete, setPendingDelete] = useState<UserOut | null>(null)

  const authQuery = useQuery({ queryKey: queryKeys.auth, queryFn: api.getAuthStatus })
  const usersQuery = useQuery({ queryKey: queryKeys.users, queryFn: api.listUsers })
  const users = usersQuery.data ?? []
  const currentEmail = authQuery.data?.email
  const domain = authQuery.data?.allowed_domain ?? 'peoplebox.ai'
  const adminCount = users.filter((user) => user.role === 'admin').length
  const hasOwner = users.some((user) => user.owner)

  const createMutation = useMutation({
    mutationFn: api.createUser,
    onSuccess: (created) => {
      notifySuccess(`Added ${created.email}.`)
      setEmail('')
      setRole('reader')
      queryClient.invalidateQueries({ queryKey: queryKeys.users })
    },
  })

  const updateMutation = useMutation({
    mutationFn: ({ userId, nextRole }: { userId: number; nextRole: UserRole }) =>
      api.updateUser(userId, { role: nextRole }),
    onSuccess: (updated) => {
      notifySuccess(`${updated.email} is now a ${roleLabel(updated.role).toLowerCase()}.`)
      queryClient.invalidateQueries({ queryKey: queryKeys.users })
      queryClient.invalidateQueries({ queryKey: queryKeys.auth })
    },
  })

  const deleteMutation = useMutation({
    mutationFn: (userId: number) => api.deleteUser(userId),
    onSuccess: (_result, userId) => {
      const removed = users.find((user) => user.id === userId)
      notifySuccess(removed ? `Removed ${removed.email}.` : 'User removed.')
      setPendingDelete(null)
      queryClient.invalidateQueries({ queryKey: queryKeys.users })
    },
  })

  const onCreate = (event: FormEvent) => {
    event.preventDefault()
    createMutation.mutate({ email, role })
  }

  return (
    <Card>
      <CardHeader className="border-b">
        <CardTitle>App Users</CardTitle>
        <CardDescription>
          Anyone with a @{domain} Google account can sign in and starts as a reader. Add
          someone here to give them a role before their first sign-in. Admins can open
          Settings; managers can also run Linear refreshes. The owner is set in the server
          config and is always an admin.
        </CardDescription>
      </CardHeader>
      <CardContent className="gap-6">
        <form
          className="grid items-end gap-3 sm:grid-cols-2 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,12rem)_auto]"
          onSubmit={onCreate}
        >
          <div className="flex min-w-0 flex-col gap-2 xl:col-span-2">
            <Label htmlFor="new-user-email">Email</Label>
            <Input
              id="new-user-email"
              name="email"
              type="email"
              autoComplete="off"
              placeholder={`name@${domain}`}
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </div>
          <div className="flex min-w-0 flex-col gap-2">
            <Label htmlFor="new-user-role">Role</Label>
            <OptionSelect
              items={ROLES}
              value={role}
              onValueChange={setRole}
              id="new-user-role"
              className="h-9 !w-full min-w-0"
            />
          </div>
          <Button type="submit" className="h-9" disabled={createMutation.isPending}>
            {createMutation.isPending ? 'Adding…' : 'Add user'}
          </Button>
        </form>

        <QueryPanelBody
          isLoading={usersQuery.isLoading}
          isError={usersQuery.isError}
          error={usersQuery.error}
          skeleton={<Skeleton className="h-32 w-full" />}
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Email</TableHead>
                <TableHead>Role</TableHead>
                <TableHead className="text-right"> </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {users.map((user) => {
                const isSelf = user.email === currentEmail
                // The owner always stays admin, so with an owner no one else is "last".
                const lastAdmin = user.role === 'admin' && !hasOwner && adminCount <= 1
                const locked = user.owner || lastAdmin
                return (
                  <TableRow key={user.id}>
                    <TableCell>
                      <span className="font-medium">{user.email}</span>
                      {user.owner ? (
                        <Badge variant="outline" className="ml-2">
                          Owner
                        </Badge>
                      ) : null}
                      {isSelf ? (
                        <Badge variant="secondary" className="ml-2">
                          You
                        </Badge>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      <OptionSelect
                        items={ROLES}
                        value={user.role}
                        onValueChange={(nextRole) =>
                          updateMutation.mutate({ userId: user.id, nextRole })
                        }
                        className="w-32"
                        aria-label={`Role for ${user.email}`}
                        disabled={updateMutation.isPending || locked}
                      />
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={isSelf || locked || deleteMutation.isPending}
                        onClick={() => setPendingDelete(user)}
                      >
                        Remove
                      </Button>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </QueryPanelBody>
      </CardContent>

      <ConfirmDialog
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null)
        }}
        title={<>Remove {pendingDelete?.email}?</>}
        description="Their role is cleared. They can still sign in with Google, as a reader."
        onConfirm={() => pendingDelete && deleteMutation.mutate(pendingDelete.id)}
      />
    </Card>
  )
}
