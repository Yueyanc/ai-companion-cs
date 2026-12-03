import type { UserRole } from '@companion/protocol';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useEffect, useState } from 'react';
import { Navigate, Route, Routes } from 'react-router';
import { Toaster, toast } from 'sonner';
import { companionApi, setUnauthorizedHandler } from './api/client';
import { AppShell } from './components/layout/AppShell';
import { Skeleton } from './components/ui/skeleton';
import { ChangePasswordDialog } from './features/auth/ChangePasswordDialog';
import { LoginView } from './features/auth/LoginView';
import { queryKeys } from './lib/query-client';
import { useTheme } from './lib/theme';

const KnowledgeView = lazy(() =>
  import('./features/knowledge/KnowledgeView').then(m => ({ default: m.KnowledgeView }))
);
const KnowledgeDocReaderView = lazy(() =>
  import('./features/knowledge/KnowledgeDocReaderView').then(m => ({
    default: m.KnowledgeDocReaderView
  }))
);
const SimulatorView = lazy(() =>
  import('./features/simulator/SimulatorView').then(m => ({ default: m.SimulatorView }))
);
const ConversationsView = lazy(() =>
  import('./features/conversations/ConversationsView').then(m => ({
    default: m.ConversationsView
  }))
);
const QaReviewView = lazy(() =>
  import('./features/qa/QaReviewView').then(m => ({ default: m.QaReviewView }))
);
const ClientsView = lazy(() =>
  import('./features/clients/ClientsView').then(m => ({ default: m.ClientsView }))
);
const PersonalPlansView = lazy(() =>
  import('./features/personal/PersonalPlansView').then(m => ({
    default: m.PersonalPlansView
  }))
);
const SettingsView = lazy(() =>
  import('./features/settings/SettingsView').then(m => ({
    default: m.SettingsView
  }))
);

function PageFallback() {
  return (
    <div className="space-y-3 py-2">
      <Skeleton className="h-14 w-full rounded-2xl" />
      <Skeleton className="h-[480px] w-full rounded-2xl" />
    </div>
  );
}

export function App() {
  const { resolvedTheme } = useTheme();
  const qc = useQueryClient();
  const [changePwdOpen, setChangePwdOpen] = useState(false);

  const { data: auth, isLoading } = useQuery({
    queryKey: queryKeys.auth,
    queryFn: () => companionApi.getAuthStatus(),
    retry: false
  });

  useEffect(() => {
    setUnauthorizedHandler(() => {
      qc.setQueryData(queryKeys.auth, {
        authRequired: true,
        authenticated: false,
        username: null,
        role: null,
        displayName: null
      });
    });
    return () => setUnauthorizedHandler(null);
  }, [qc]);

  async function handleLogin(username: string, password: string) {
    const res = await companionApi.login(username, password);
    qc.setQueryData(queryKeys.auth, {
      authRequired: true,
      authenticated: true,
      username: res.username ?? username,
      role: res.role ?? 'admin',
      displayName: res.displayName ?? null
    });
    await qc.invalidateQueries();
    toast.success(`欢迎回来，${res.displayName?.trim() || res.username || username}`);
  }

  async function handleLogout() {
    try {
      await companionApi.logout();
    } finally {
      setChangePwdOpen(false);
      qc.setQueryData(queryKeys.auth, {
        authRequired: true,
        authenticated: false,
        username: null,
        role: null,
        displayName: null
      });
      qc.clear();
      qc.setQueryData(queryKeys.auth, {
        authRequired: true,
        authenticated: false,
        username: null,
        role: null,
        displayName: null
      });
      toast.info('已退出登录');
    }
  }

  const userRole: UserRole = !auth?.authRequired
    ? 'admin'
    : auth?.role === 'support'
      ? 'support'
      : 'admin';
  const isAdmin = userRole === 'admin';
  const defaultRoute = isAdmin ? '/knowledge' : '/conversations';

  return (
    <>
      {isLoading ? (
        <div className="h-screen bg-[var(--surface-canvas)]" />
      ) : auth?.authRequired && !auth.authenticated ? (
        <LoginView onLogin={handleLogin} />
      ) : (
        <>
          <Routes>
            <Route
              element={
                <AppShell
                  authRequired={Boolean(auth?.authRequired)}
                  username={auth?.username ?? null}
                  displayName={auth?.displayName ?? null}
                  role={userRole}
                  onOpenChangePassword={() => setChangePwdOpen(true)}
                  onLogout={() => void handleLogout()}
                />
              }
            >
              <Route index element={<Navigate to={defaultRoute} replace />} />
              <Route
                path="/knowledge"
                element={
                  isAdmin ? (
                    <Suspense fallback={<PageFallback />}>
                      <KnowledgeView />
                    </Suspense>
                  ) : (
                    <Navigate to={defaultRoute} replace />
                  )
                }
              />
              <Route
                path="/knowledge/docs/:docId"
                element={
                  isAdmin ? (
                    <Suspense fallback={<PageFallback />}>
                      <KnowledgeDocReaderView />
                    </Suspense>
                  ) : (
                    <Navigate to={defaultRoute} replace />
                  )
                }
              />
              <Route
                path="/simulator"
                element={
                  <Suspense fallback={<PageFallback />}>
                    <SimulatorView />
                  </Suspense>
                }
              />
              <Route
                path="/conversations"
                element={
                  <Suspense fallback={<PageFallback />}>
                    <ConversationsView canPromoteQa={isAdmin} />
                  </Suspense>
                }
              />
              <Route
                path="/qa"
                element={
                  isAdmin ? (
                    <Suspense fallback={<PageFallback />}>
                      <QaReviewView />
                    </Suspense>
                  ) : (
                    <Navigate to={defaultRoute} replace />
                  )
                }
              />
              <Route
                path="/clients"
                element={
                  <Suspense fallback={<PageFallback />}>
                    <ClientsView />
                  </Suspense>
                }
              />
              <Route
                path="/plans"
                element={
                  <Suspense fallback={<PageFallback />}>
                    <PersonalPlansView />
                  </Suspense>
                }
              />
              <Route
                path="/settings"
                element={
                  isAdmin ? (
                    <Suspense fallback={<PageFallback />}>
                      <SettingsView />
                    </Suspense>
                  ) : (
                    <Navigate to={defaultRoute} replace />
                  )
                }
              />
              <Route path="*" element={<Navigate to={defaultRoute} replace />} />
            </Route>
          </Routes>

          <ChangePasswordDialog
            open={changePwdOpen}
            username={auth?.username ?? null}
            onOpenChange={setChangePwdOpen}
          />
        </>
      )}

      <Toaster theme={resolvedTheme} richColors position="bottom-right" />
    </>
  );
}
