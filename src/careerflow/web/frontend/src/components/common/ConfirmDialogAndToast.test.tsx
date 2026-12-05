import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ConfirmDialog } from './ConfirmDialog'
import { ToastViewport } from './ToastViewport'
import { confirmAction, toast, useAppStore } from '@/store/useAppStore'

beforeEach(() => {
  useAppStore.getState().clearToasts()
  useAppStore.getState().closeConfirm(false)
})

afterEach(() => {
  cleanup()
  useAppStore.getState().clearToasts()
  useAppStore.getState().closeConfirm(false)
})

describe('ConfirmDialog & ToastViewport', () => {
  it('resolves true when user clicks confirm and false when pressing Escape or cancel', async () => {
    render(
      <>
        <ConfirmDialog />
        <ToastViewport />
      </>,
    )

    let resultPromise!: Promise<boolean>
    act(() => {
      resultPromise = confirmAction({
        title: '确认删除岗位',
        description: '删除后可在回收站恢复。',
        confirmText: '确认删除',
        variant: 'danger',
      })
    })

    const dialog = screen.getByRole('alertdialog')
    expect(dialog.textContent).toContain('确认删除岗位')
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }))
    expect(await resultPromise).toBe(true)
    expect(screen.queryByRole('alertdialog')).toBeNull()

    act(() => {
      resultPromise = confirmAction({
        title: '停止任务',
        description: '确认停止吗？',
      })
    })
    expect(screen.getByRole('alertdialog')).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(await resultPromise).toBe(false)
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('displays toast notifications and dismisses them on click', () => {
    render(<ToastViewport />)
    act(() => {
      toast.success('配置已保存', '已同步至本地配置文件')
      toast.error('网络错误')
    })

    expect(screen.getByText('配置已保存')).toBeTruthy()
    expect(screen.getByText('已同步至本地配置文件')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('网络错误')

    const closeButtons = screen.getAllByRole('button', { name: '关闭通知' })
    fireEvent.click(closeButtons[0])
    expect(screen.queryByText('配置已保存')).toBeNull()
  })
})
