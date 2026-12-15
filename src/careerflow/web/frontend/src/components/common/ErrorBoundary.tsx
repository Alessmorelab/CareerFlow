import { Component, type ErrorInfo, type ReactNode } from 'react'
import { AlertTriangle, RefreshCw, RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'

interface ErrorBoundaryProps {
  children: ReactNode
}

interface ErrorBoundaryState {
  hasError: boolean
  errorMessage: string
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || '界面渲染时发生未预期错误',
    }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('CareerFlow UI ErrorBoundary caught:', error, info)
  }

  private handleReset = () => {
    this.setState({ hasError: false, errorMessage: '' })
  }

  private handleReload = () => {
    window.location.reload()
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children
    }

    return (
      <div className="flex min-h-screen items-center justify-center bg-background p-6 text-foreground">
        <div role="alert" className="w-full max-w-md rounded-lg border border-card-border border-t-[3px] border-t-danger bg-card p-6">
          <div>
            <div className="min-w-0">
              <h1 className="flex items-center gap-2 text-base font-semibold text-foreground">
                <AlertTriangle className="h-4 w-4 shrink-0 text-danger" aria-hidden="true" />
                页面出错了
              </h1>
              <p className="mt-1 text-sm leading-6 text-muted">
                界面渲染失败，本地数据没有受影响。可以先试试恢复视图，不行再刷新页面。
              </p>
            </div>
          </div>
          {this.state.errorMessage && (
            <pre className="mt-4 max-h-32 overflow-auto whitespace-pre-wrap break-words rounded-xl border border-card-border bg-surface p-3 font-mono text-xs text-danger">
              {this.state.errorMessage}
            </pre>
          )}
          <div className="mt-5 flex justify-end gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={this.handleReset}>
              <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
              尝试恢复
            </Button>
            <Button type="button" size="sm" onClick={this.handleReload}>
              <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
              重新加载页面
            </Button>
          </div>
        </div>
      </div>
    )
  }
}
