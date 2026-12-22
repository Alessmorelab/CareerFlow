import { useEffect, useState } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { QueryClientProvider } from '@tanstack/react-query'
import { Sidebar } from '@/components/layout/Sidebar'
import { Header } from '@/components/layout/Header'
import { OnboardingTour } from '@/components/onboarding/OnboardingTour'
import { ErrorBoundary } from '@/components/common/ErrorBoundary'
import { ConfirmDialog } from '@/components/common/ConfirmDialog'
import { ToastViewport } from '@/components/common/ToastViewport'
import { createAppQueryClient } from '@/lib/queryClient'
import { useAppStore } from '@/store/useAppStore'
import WorkbenchPage from '@/pages/WorkbenchPage'
import JobsPage from '@/pages/JobsPage'
import OutreachPage from '@/pages/OutreachPage'
import SettingsPage from '@/pages/SettingsPage'

function AppShell() {
  const collapsed = useAppStore(state => state.sidebarCollapsed)
  const toggleSidebar = useAppStore(state => state.toggleSidebar)
  const mobileOpen = useAppStore(state => state.mobileNavOpen)
  const setMobileOpen = useAppStore(state => state.setMobileNavOpen)

  useEffect(() => {
    if (!mobileOpen) return
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMobileOpen(false)
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [mobileOpen, setMobileOpen])

  const handleToggleNavigation = () => {
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      setMobileOpen(!mobileOpen)
      return
    }
    toggleSidebar()
  }

  return (
    <div className="flex h-screen overflow-hidden bg-background text-foreground">
      {mobileOpen && (
        <button
          type="button"
          aria-label="关闭导航"
          onClick={() => setMobileOpen(false)}
          className="fixed inset-0 z-30 bg-black/30 backdrop-blur-sm motion-safe:animate-fade-in md:hidden"
        />
      )}
      <Sidebar
        collapsed={collapsed}
        mobileOpen={mobileOpen}
        onToggle={handleToggleNavigation}
        onNavigate={() => setMobileOpen(false)}
      />
      {/* 顶栏和内容共用这一个滚动容器，内容从半透明顶栏下面滑过 */}
      <div className="flex min-w-0 flex-1 flex-col overflow-y-auto">
        <Header mobileOpen={mobileOpen} onToggle={handleToggleNavigation} />
        <main className="min-w-0 flex-1 px-4 py-5 md:px-8 md:py-8">
          <Routes>
            <Route path="/" element={<Navigate to="/workbench" replace />} />
            <Route path="/workbench" element={<WorkbenchPage />} />
            <Route path="/jobs" element={<JobsPage />} />
            <Route path="/outreach" element={<OutreachPage />} />
            <Route path="/monitor" element={<Navigate to="/outreach" replace />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/config" element={<Navigate to="/settings" replace />} />
            <Route path="*" element={<Navigate to="/workbench" replace />} />
          </Routes>
        </main>
      </div>
      <OnboardingTour />
      <ConfirmDialog />
      <ToastViewport />
    </div>
  )
}

export default function App() {
  const [queryClient] = useState(createAppQueryClient)

  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <AppShell />
        </BrowserRouter>
      </QueryClientProvider>
    </ErrorBoundary>
  )
}
