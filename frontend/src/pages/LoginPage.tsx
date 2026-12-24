import { useQuery } from '@tanstack/react-query'
import { getRouteApi } from '@tanstack/react-router'
import { buttonVariants } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { cn } from 'cn'
import { api, GOOGLE_SIGN_IN_URL } from '../api'
import { queryKeys } from '../lib/queryKeys'

const route = getRouteApi('/login')

/** What went wrong, from the reason code the Google callback sends back. */
function signInError(code: string | undefined, domain: string): string | null {
  if (!code) return null
  if (code === 'domain') return `That isn't a @${domain} account. Pick your work account.`
  if (code === 'unverified') return 'That Google account has no verified email address.'
  if (code === 'cancelled') return 'Sign-in was cancelled.'
  if (code === 'expired') return 'The sign-in took too long or was started elsewhere. Try again.'
  if (code === 'not_configured') return 'Google sign-in is not set up on this server yet.'
  if (code === 'google_unreachable') return 'Could not reach Google. Try again.'
  return 'Google did not accept the sign-in. Try again.'
}

function GoogleMark() {
  return (
    <svg viewBox="0 0 48 48" className="size-4" aria-hidden="true">
      <path
        fill="#FFC107"
        d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.2-.1-2.3-.4-3.5z"
      />
      <path
        fill="#FF3D00"
        d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"
      />
      <path
        fill="#4CAF50"
        d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"
      />
      <path
        fill="#1976D2"
        d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.2-.1-2.3-.4-3.5z"
      />
    </svg>
  )
}

export function LoginPage() {
  const { error } = route.useSearch()
  const statusQuery = useQuery({ queryKey: queryKeys.auth, queryFn: api.getAuthStatus })
  const domain = statusQuery.data?.allowed_domain ?? 'peoplebox.ai'
  const configured = statusQuery.data?.google_configured ?? true
  const message = signInError(configured ? error : 'not_configured', domain)

  return (
    <div className="flex min-h-dvh flex-col items-center justify-center bg-background px-4">
      <div className="mb-6 flex items-center gap-2 text-sm font-semibold">
        <span className="size-5 rounded-md bg-gradient-to-br from-primary to-amber-600" />
        Engineering Efficiency
      </div>
      <Card className="w-full max-w-sm">
        <CardHeader className="border-b">
          <CardTitle>Sign in</CardTitle>
          <CardDescription>Use your @{domain} Google account.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {message ? (
            <p className="text-sm text-destructive" role="alert">
              {message}
            </p>
          ) : null}
          {configured ? (
            <a
              href={GOOGLE_SIGN_IN_URL}
              className={cn(buttonVariants({ variant: 'outline' }), 'w-full gap-2')}
              aria-disabled={statusQuery.isLoading}
            >
              <GoogleMark />
              Sign in with Google
            </a>
          ) : (
            <p className="text-sm text-muted-foreground">
              An admin needs to set EE_GOOGLE_CLIENT_ID and EE_GOOGLE_CLIENT_SECRET on the
              server.
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
