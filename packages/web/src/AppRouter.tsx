import React, { lazy, Suspense, useState } from 'react'
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { cloudLaunched } from './lib/cloudLaunch'
import { legacyVaultTarget } from './pages/vault/vaultTabs'
import AppLayout from './App'
import { CenteredLoader } from './components/CenteredLoader'
import { bootReleased, useBootHold } from './lib/bootSplash'
import { gated, hostRoutes, hostSettingsRoutes, routerProps } from './components/CloudSlotParts'

const CloudSessionsPage = lazy(() => import('./pages/CloudSessionsPage'))
const HomePage = lazy(() => import('./pages/HomePage'))
const StartPage = lazy(() => import('./pages/HomePage').then(m => ({ default: m.StartPage })))
const UsageNowPage = lazy(() => import('./pages/usage/UsageNowPage'))
const UsageAccountsPage = lazy(() => import('./pages/usage/UsageAccountsPage'))
const UsageSchedulePage = lazy(() => import('./pages/usage/UsageSchedulePage'))
const UsagePlanPage = lazy(() => import('./pages/usage/UsagePlanPage'))
const UsageLimitsPage = lazy(() => import('./pages/usage/UsageLimitsPage'))
const UsageHistoryPage = lazy(() => import('./pages/usage/UsageHistoryPage'))
const LeadersPage = lazy(() => import('./pages/leadership/LeadersPage'))
const CheckinsPage = lazy(() => import('./pages/leadership/CheckinsPage'))
const HandoffsPage = lazy(() => import('./pages/leadership/HandoffsPage'))
const AwayPage = lazy(() => import('./pages/leadership/AwayPage'))
const CostsPage = lazy(() => import('./pages/CostsPage'))
const TopUsagePage = lazy(() => import('./pages/TopUsagePage'))
const RepositoriesPage = lazy(() => import('./pages/RepositoriesPage'))
const RepoDetailPage = lazy(() => import('./pages/RepoDetailPage'))
const TagsPage = lazy(() => import('./pages/TagsPage'))
const VaultPage = lazy(() => import('./pages/VaultPage'))
const TasksPage = lazy(() => import('./pages/TasksPage'))
const TaskActivityPage = lazy(() => import('./pages/TaskActivityPage'))
const DeliveryCalendarPage = lazy(() => import('./pages/DeliveryCalendarPage'))
const TagDetailPage = lazy(() => import('./pages/TagDetailPage'))
const ToolsPage = lazy(() => import('./pages/ToolsPage'))
const CustomPage = lazy(() => import('./pages/CustomPage'))
const ComparePage = lazy(() => import('./pages/ComparePage'))
const BenchmarkPage = lazy(() => import('./pages/BenchmarkPage'))
const BenchmarkHowItWorksPage = lazy(() => import('./pages/BenchmarkPage').then(m => ({ default: m.BenchmarkHowItWorksPage })))
const ExportPage = lazy(() => import('./pages/ExportPage'))
// Every /sessions route renders through `SessionRoute`: ONE shell for every harness, native included
// (UI.UNIFY) — `SessionsPage` at all three, one component type, so the
// workspace's aside stays mounted across selections exactly as before.
const SessionRoute = lazy(() => import('./pages/SessionRoute'))
const WorkflowsPage = lazy(() => import('./pages/WorkflowsPage'))
const SettingsPage = lazy(() => import('./pages/settings/SettingsPage'))
const PreferencesSettings = lazy(() => import('./pages/settings/PreferencesSettings'))
const AccessibilitySettings = lazy(() => import('./pages/settings/AccessibilitySettings'))
const NotificationsSettings = lazy(() => import('./pages/settings/NotificationsSettings'))
const SessionsSettings = lazy(() => import('./pages/settings/SessionsSettings'))
const DataSourcesSettings = lazy(() => import('./pages/settings/DataSourcesSettings'))
const BackupSettings = lazy(() => import('./pages/settings/BackupSettings'))
const CloudSettings = lazy(() => import('./pages/settings/CloudSettings'))
const InstallSettings = lazy(() => import('./pages/settings/InstallSettings'))
const WhatsNewSettings = lazy(() => import('./pages/settings/WhatsNewSettings'))
const ChatSettings = lazy(() => import('./pages/settings/ChatSettings'))
const EnvironmentSettings = lazy(() => import('./pages/settings/EnvironmentSettings'))
const BrowserSettings = lazy(() => import('./pages/settings/BrowserSettings'))
const ProvidersSettings = lazy(() => import('./pages/settings/ProvidersSettings'))
const MemorySettings = lazy(() => import('./pages/settings/MemorySettings'))
const PricingSettings = lazy(() => import('./pages/settings/PricingSettings'))
const BillingSettings = lazy(() => import('./pages/settings/BillingSettings'))
const EngineSurfacePageRoute = lazy(() => import('./pages/EngineSurfacePageRoute'))

/**
 * A route's lazy chunk is on its way. During the BOOT this is the first route of the app, and the
 * boot splash is still up: the fallback holds it (`lib/bootSplash.ts`), so the one loader keeps
 * running until the page itself can paint instead of the splash fading out onto a second loader.
 * After the boot it is the in-page loader for a route change.
 */
function PageFallback() {
  const [underSplash] = useState(() => !bootReleased())
  useBootHold(underSplash)
  if (underSplash) return null
  return <CenteredLoader label="Loading" testId="route-loading" />
}

export default function AppRouter() {
  return (
    <BrowserRouter {...routerProps()}>
      <Routes>
        {/* `routerProps`/`gated`/`hostRoutes`: an optional host slot's reads (lib/cloudSlot.ts); empty locally. */}
        <Route element={gated(<AppLayout />)}>
          <Route index element={<Suspense fallback={<PageFallback />}><HomePage /></Suspense>} />
          <Route path="home" element={<Suspense fallback={<PageFallback />}><StartPage /></Suspense>} />
          <Route path="usage" element={<Suspense fallback={<PageFallback />}><UsageNowPage /></Suspense>} />
          <Route path="usage/accounts" element={<Suspense fallback={<PageFallback />}><UsageAccountsPage /></Suspense>} />
          <Route path="usage/schedule" element={<Suspense fallback={<PageFallback />}><UsageSchedulePage /></Suspense>} />
          <Route path="usage/plan" element={<Suspense fallback={<PageFallback />}><UsagePlanPage /></Suspense>} />
          <Route path="usage/limits" element={<Suspense fallback={<PageFallback />}><UsageLimitsPage /></Suspense>} />
          <Route path="usage/history" element={<Suspense fallback={<PageFallback />}><UsageHistoryPage /></Suspense>} />
          <Route path="leadership" element={<Suspense fallback={<PageFallback />}><LeadersPage /></Suspense>} />
          <Route path="leadership/checkins" element={<Suspense fallback={<PageFallback />}><CheckinsPage /></Suspense>} />
          <Route path="leadership/handoffs" element={<Suspense fallback={<PageFallback />}><HandoffsPage /></Suspense>} />
          <Route path="leadership/away" element={<Suspense fallback={<PageFallback />}><AwayPage /></Suspense>} />
          <Route path="costs" element={<Suspense fallback={<PageFallback />}><CostsPage /></Suspense>} />
          <Route path="top" element={<Suspense fallback={<PageFallback />}><TopUsagePage /></Suspense>} />
          {/* The sessions WORKSPACE. `:sessionId` is optional because the workspace has a landing
              state of its own — the active fleet's summary — rather than being blank until you pick
              something. One route with an optional segment, not two, so the aside stays mounted and
              the list does not flash on every selection. */}
          <Route path="sessions" element={<Suspense fallback={<PageFallback />}><SessionRoute /></Suspense>} />
          <Route path="sessions/:sessionId" element={<Suspense fallback={<PageFallback />}><SessionRoute /></Suspense>} />
          {/* The DEDICATED terminal — its own place rather than a mode of the page above. A route
              survives a reload, is a link somebody can send, gives a phone the router's own back
              gesture, and cannot be lost by a re-render; `?pane=` carries which screen it shows, or
              a shared link would open on whichever pane the recipient last used. See
              `lib/terminalSurface.ts`. */}
          <Route path="sessions/:sessionId/terminal" element={<Suspense fallback={<PageFallback />}><SessionRoute /></Suspense>} />
          <Route path="workflows" element={<Suspense fallback={<PageFallback />}><WorkflowsPage /></Suspense>} />
          {/* GONE, and redirected rather than 404'd. Its two panels — top projects and
              languages — are on Home, and the dimension the page was really asked for is the
              REPOSITORY, which is the same repo across machines where a project path is not.
              A bookmark, a pinned tab or an old link still lands somewhere that answers. */}
          <Route path="projects" element={<Navigate to="/repositories" replace />} />
          <Route path="repositories" element={<Suspense fallback={<PageFallback />}><RepositoriesPage /></Suspense>} />
          <Route path="repo/:id" element={<Suspense fallback={<PageFallback />}><RepoDetailPage /></Suspense>} />
          <Route path="tasks" element={<Suspense fallback={<PageFallback />}><TasksPage /></Suspense>} />
          <Route path="tasks/metrics" element={<Suspense fallback={<PageFallback />}><TasksPage /></Suspense>} />
          <Route path="tasks/board" element={<Suspense fallback={<PageFallback />}><TasksPage /></Suspense>} />
          <Route path="tasks/table" element={<Suspense fallback={<PageFallback />}><TasksPage /></Suspense>} />
          <Route path="tasks/live" element={<Suspense fallback={<PageFallback />}><TasksPage /></Suspense>} />
          <Route path="tasks/calendar" element={<Suspense fallback={<PageFallback />}><DeliveryCalendarPage /></Suspense>} />
          <Route path="tasks/activity" element={<Suspense fallback={<PageFallback />}><TaskActivityPage /></Suspense>} />
          <Route path="tasks/:id" element={<Suspense fallback={<PageFallback />}><TasksPage /></Suspense>} />
          <Route path="tags" element={<Suspense fallback={<PageFallback />}><TagsPage /></Suspense>} />
          <Route path="vault" element={<Suspense fallback={<PageFallback />}><VaultPage /></Suspense>} />
          <Route path="tags/:id" element={<Suspense fallback={<PageFallback />}><TagDetailPage /></Suspense>} />
          <Route path="tools" element={<Suspense fallback={<PageFallback />}><ToolsPage /></Suspense>} />
          <Route path="custom" element={<Suspense fallback={<PageFallback />}><CustomPage /></Suspense>} />
          {/* Hardware stopped being a page — it is a modal opened from the sticky header (and from
              the mobile "More" sheet). The route is kept as a redirect so an existing bookmark
              lands somewhere rather than on a blank screen: this router has no catch-all. */}
          <Route path="hardware" element={<Navigate to="/" replace />} />
          <Route path="compare" element={<Suspense fallback={<PageFallback />}><ComparePage /></Suspense>} />
          <Route path="benchmark" element={<Suspense fallback={<PageFallback />}><BenchmarkPage /></Suspense>} />
          <Route path="benchmark/como-funciona" element={<Suspense fallback={<PageFallback />}><BenchmarkHowItWorksPage /></Suspense>} />
          <Route path="export" element={<Suspense fallback={<PageFallback />}><ExportPage /></Suspense>} />
          {hostRoutes()}
          {/* RN.12: the Cloud's sessions exist only once the Cloud is announced. */}
          {cloudLaunched() && <Route path="cloud-sessions" element={<Suspense fallback={<PageFallback />}><CloudSessionsPage /></Suspense>} />}
          {cloudLaunched() && <Route path="cloud-sessions/:id" element={<Suspense fallback={<PageFallback />}><CloudSessionsPage /></Suspense>} />}
          {/* An engine surface announced for the `rail` placement, mounted as a page (engine-api 1.18). */}
          <Route path="x/:surfaceId" element={<Suspense fallback={<PageFallback />}><EngineSurfacePageRoute /></Suspense>} />
          <Route path="settings" element={<Suspense fallback={<PageFallback />}><SettingsPage /></Suspense>}>
            <Route index element={<Navigate to="preferences" replace />} />
            {hostSettingsRoutes()}
            <Route path="preferences" element={<Suspense fallback={<PageFallback />}><PreferencesSettings /></Suspense>} />
            <Route path="accessibility" element={<Suspense fallback={<PageFallback />}><AccessibilitySettings /></Suspense>} />
            <Route path="notifications" element={<Suspense fallback={<PageFallback />}><NotificationsSettings /></Suspense>} />
            <Route path="sessions" element={<Suspense fallback={<PageFallback />}><SessionsSettings /></Suspense>} />
            <Route path="data-sources" element={<Suspense fallback={<PageFallback />}><DataSourcesSettings /></Suspense>} />
            <Route path="backup" element={<Suspense fallback={<PageFallback />}><BackupSettings /></Suspense>} />
            <Route path="cloud" element={cloudLaunched() ? <Suspense fallback={<PageFallback />}><CloudSettings /></Suspense> : <Navigate to="/settings/preferences" replace />} />
            {/* Install / update / uninstall moved to Usage → Accounts & assistants; an old bookmark lands there. */}
            <Route path="harnesses" element={<Navigate to={{ pathname: '/usage/accounts', hash: '#assistentes' }} replace />} />
            <Route path="pricing" element={<Suspense fallback={<PageFallback />}><PricingSettings /></Suspense>} />
            <Route path="billing" element={<Suspense fallback={<PageFallback />}><BillingSettings /></Suspense>} />
            <Route path="install" element={<Suspense fallback={<PageFallback />}><InstallSettings /></Suspense>} />
            <Route path="whatsnew" element={<Suspense fallback={<PageFallback />}><WhatsNewSettings /></Suspense>} />
            <Route path="live" element={<Navigate to="/settings/preferences" replace />} />
            <Route path="chat" element={<Suspense fallback={<PageFallback />}><ChatSettings /></Suspense>} />
            <Route path="environment" element={<Suspense fallback={<PageFallback />}><EnvironmentSettings /></Suspense>} />
            <Route path="browser" element={<Suspense fallback={<PageFallback />}><BrowserSettings /></Suspense>} />
            {/* VAULT v4 (2026-10-06): the vault has ONE page, `/vault`. The old Settings → Vault screen's
                controls live in its tabs now; a bookmark or an old link lands on the tab that holds them. */}
            <Route path="vault" element={<LegacyVaultRedirect />} />
            <Route path="providers" element={<Suspense fallback={<PageFallback />}><ProvidersSettings /></Suspense>} />
            <Route path="memory" element={<Suspense fallback={<PageFallback />}><MemorySettings /></Suspense>} />
            {/* A removed or unknown section (e.g. an old `/settings/connection` link) lands on
                Preferences instead of an empty panel. */}
            <Route path="*" element={<Navigate to="/settings/preferences" replace />} />
          </Route>
          {/* People say "live" for the Live Delivery board; and an address no route names must never leave the
              boot screen up forever ("No routes matched location"), so everything else lands on the home page. */}
          <Route path="live" element={<Navigate to="/tasks/live" replace />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </BrowserRouter>
  )
}

/** `/settings/vault` (the old screen) → the `/vault` tab that holds its controls now. */
function LegacyVaultRedirect() {
  const loc = useLocation()
  return <Navigate to={legacyVaultTarget(loc.search)} replace />
}
