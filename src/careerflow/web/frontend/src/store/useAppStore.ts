import { create } from 'zustand'

export type ThemeMode = 'light' | 'dark' | 'system'

export interface ToastItem {
  id: string
  type: 'success' | 'error' | 'warning' | 'info'
  title: string
  description?: string
  duration?: number
}

export interface ConfirmOptions {
  title: string
  description: string
  confirmText?: string
  cancelText?: string
  variant?: 'default' | 'danger'
  onConfirm?: () => Promise<void> | void
}

interface ActiveConfirm extends ConfirmOptions {
  resolve: (confirmed: boolean) => void
}

const SIDEBAR_STORAGE_KEY = 'careerflow-sidebar-collapsed'
const THEME_STORAGE_KEY = 'careerflow-theme'

function readInitialSidebarCollapsed(): boolean {
  try {
    const saved = localStorage.getItem(SIDEBAR_STORAGE_KEY)
    if (saved === 'true' || saved === 'false') return saved === 'true'
  } catch {
    // Ignore storage access errors in restricted environments.
  }
  return typeof window !== 'undefined' ? window.innerWidth < 1280 : false
}

function readInitialThemeMode(): ThemeMode {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY)
    if (saved === 'light' || saved === 'dark' || saved === 'system') return saved
  } catch {
    // Ignore storage access errors.
  }
  return 'system'
}

interface AppState {
  sidebarCollapsed: boolean
  mobileNavOpen: boolean
  themeMode: ThemeMode
  logDrawerOpen: boolean
  selectedJobIds: string[]
  toasts: ToastItem[]
  confirmDialog: ActiveConfirm | null

  setSidebarCollapsed: (collapsed: boolean) => void
  toggleSidebar: () => void
  setMobileNavOpen: (open: boolean) => void
  setThemeMode: (mode: ThemeMode) => void
  setLogDrawerOpen: (open: boolean) => void
  toggleLogDrawer: () => void
  setSelectedJobIds: (ids: string[] | ((prev: string[]) => string[])) => void
  toggleSelectedJobId: (id: string) => void
  clearSelectedJobIds: () => void
  addToast: (toast: Omit<ToastItem, 'id'>) => string
  removeToast: (id: string) => void
  clearToasts: () => void
  openConfirm: (options: ConfirmOptions) => Promise<boolean>
  closeConfirm: (confirmed: boolean) => void
}

let toastSeq = 0

export const useAppStore = create<AppState>((set, get) => ({
  sidebarCollapsed: readInitialSidebarCollapsed(),
  mobileNavOpen: false,
  themeMode: readInitialThemeMode(),
  logDrawerOpen: false,
  selectedJobIds: [],
  toasts: [],
  confirmDialog: null,

  setSidebarCollapsed: (collapsed) => {
    set({ sidebarCollapsed: collapsed })
    try {
      localStorage.setItem(SIDEBAR_STORAGE_KEY, String(collapsed))
    } catch {
      // Optional persistence.
    }
  },

  toggleSidebar: () => {
    const next = !get().sidebarCollapsed
    get().setSidebarCollapsed(next)
  },

  setMobileNavOpen: (open) => set({ mobileNavOpen: open }),

  setThemeMode: (mode) => {
    set({ themeMode: mode })
    try {
      localStorage.setItem(THEME_STORAGE_KEY, mode)
    } catch {
      // Optional persistence.
    }
  },

  setLogDrawerOpen: (open) => set({ logDrawerOpen: open }),
  toggleLogDrawer: () => set(state => ({ logDrawerOpen: !state.logDrawerOpen })),

  setSelectedJobIds: (ids) =>
    set(state => ({
      selectedJobIds: typeof ids === 'function' ? ids(state.selectedJobIds) : ids,
    })),

  toggleSelectedJobId: (id) =>
    set(state => ({
      selectedJobIds: state.selectedJobIds.includes(id)
        ? state.selectedJobIds.filter(item => item !== id)
        : [...state.selectedJobIds, id],
    })),

  clearSelectedJobIds: () => set({ selectedJobIds: [] }),

  addToast: (toast) => {
    const id = `cf-toast-${Date.now()}-${++toastSeq}`
    const item: ToastItem = { duration: 4000, ...toast, id }
    set(state => ({ toasts: [...state.toasts.slice(-4), item] }))
    if (item.duration && item.duration > 0 && typeof window !== 'undefined') {
      window.setTimeout(() => {
        get().removeToast(id)
      }, item.duration)
    }
    return id
  },

  removeToast: (id) =>
    set(state => ({
      toasts: state.toasts.filter(toast => toast.id !== id),
    })),

  clearToasts: () => set({ toasts: [] }),

  openConfirm: (options) => {
    const existing = get().confirmDialog
    if (existing) {
      existing.resolve(false)
    }
    return new Promise<boolean>((resolve) => {
      set({
        confirmDialog: {
          ...options,
          resolve,
        },
      })
    })
  },

  closeConfirm: (confirmed) => {
    const current = get().confirmDialog
    set({ confirmDialog: null })
    current?.resolve(confirmed)
  },
}))

export const toast = {
  success: (title: string, description?: string) =>
    useAppStore.getState().addToast({ type: 'success', title, description }),
  error: (title: string, description?: string) =>
    useAppStore.getState().addToast({ type: 'error', title, description, duration: 5500 }),
  warning: (title: string, description?: string) =>
    useAppStore.getState().addToast({ type: 'warning', title, description, duration: 4500 }),
  info: (title: string, description?: string) =>
    useAppStore.getState().addToast({ type: 'info', title, description }),
}

export function confirmAction(options: ConfirmOptions): Promise<boolean> {
  return useAppStore.getState().openConfirm(options)
}
