/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        background: 'hsl(var(--background))',
        foreground: 'hsl(var(--foreground))',
        card: {
          DEFAULT: 'hsl(var(--card))',
          foreground: 'hsl(var(--card-foreground))',
          border: 'hsl(var(--border))',
        },
        surface: {
          DEFAULT: 'hsl(var(--surface))',
          muted: 'hsl(var(--surface-muted))',
        },
        sidebar: 'hsl(var(--sidebar))',
        popover: {
          DEFAULT: 'hsl(var(--popover))',
          foreground: 'hsl(var(--popover-foreground))',
        },
        primary: {
          DEFAULT: 'hsl(var(--primary))',
          foreground: 'hsl(var(--primary-foreground))',
          solid: 'hsl(var(--primary-solid))',
        },
        secondary: {
          DEFAULT: 'hsl(var(--secondary))',
          foreground: 'hsl(var(--secondary-foreground))',
        },
        muted: {
          DEFAULT: 'hsl(var(--muted))',
          foreground: 'hsl(var(--muted-foreground))',
        },
        accent: {
          DEFAULT: 'hsl(var(--accent))',
          foreground: 'hsl(var(--accent-foreground))',
        },
        success: {
          soft: 'hsl(var(--success-soft))',
          border: 'hsl(var(--success-border))',
          DEFAULT: 'hsl(var(--success))',
          strong: 'hsl(var(--success-strong))',
          solid: 'hsl(var(--success-solid))',
        },
        warning: {
          soft: 'hsl(var(--warning-soft))',
          border: 'hsl(var(--warning-border))',
          DEFAULT: 'hsl(var(--warning))',
          strong: 'hsl(var(--warning-strong))',
          solid: 'hsl(var(--warning-solid))',
        },
        danger: {
          soft: 'hsl(var(--danger-soft))',
          border: 'hsl(var(--danger-border))',
          DEFAULT: 'hsl(var(--danger))',
          strong: 'hsl(var(--danger-strong))',
          solid: 'hsl(var(--danger-solid))',
          'solid-foreground': 'hsl(var(--danger-solid-foreground))',
        },
        info: {
          soft: 'hsl(var(--info-soft))',
          border: 'hsl(var(--info-border))',
          DEFAULT: 'hsl(var(--info))',
          strong: 'hsl(var(--info-strong))',
        },
        cyan: {
          soft: 'hsl(var(--cyan-soft))',
          border: 'hsl(var(--cyan-border))',
          DEFAULT: 'hsl(var(--cyan))',
        },
        sky: {
          soft: 'hsl(var(--sky-soft))',
          border: 'hsl(var(--sky-border))',
          DEFAULT: 'hsl(var(--sky))',
        },
        purple: {
          soft: 'hsl(var(--purple-soft))',
          border: 'hsl(var(--purple-border))',
          DEFAULT: 'hsl(var(--purple))',
        },
        star: 'hsl(var(--star))',
        border: 'hsl(var(--border))',
        input: 'hsl(var(--input))',
        control: 'hsl(var(--control))',
        ring: 'hsl(var(--ring))',
      },
      // 控件 10px，内嵌面板 12–14px，卡片 18px，弹窗 24px；按钮和标签用全圆角
      borderRadius: {
        '3xl': 'calc(var(--radius) + 12px)',
        '2xl': 'calc(var(--radius) + 6px)',
        xl: 'calc(var(--radius) + 2px)',
        lg: 'var(--radius)',
        md: 'calc(var(--radius) - 2px)',
        DEFAULT: 'calc(var(--radius) - 5px)',
        sm: 'calc(var(--radius) - 6px)',
      },
      // 卡片只有一层几乎看不见的影子，浮层和弹窗才明显抬起；深浅色分别在 globals.css 里定义
      boxShadow: {
        card: 'var(--shadow-card)',
        float: 'var(--shadow-float)',
        sheet: 'var(--shadow-sheet)',
        knob: '0 1px 3px rgb(0 0 0 / 0.2), 0 0 1px rgb(0 0 0 / 0.2)',
      },
      keyframes: {
        'fade-in': { from: { opacity: '0' }, to: { opacity: '1' } },
        'sheet-in': {
          from: { opacity: '0', transform: 'translateY(8px) scale(0.98)' },
          to: { opacity: '1', transform: 'none' },
        },
        'drawer-in': { from: { transform: 'translateX(32px)', opacity: '0' }, to: { transform: 'none', opacity: '1' } },
      },
      animation: {
        'fade-in': 'fade-in 160ms ease-out',
        'sheet-in': 'sheet-in 260ms cubic-bezier(0.22, 1, 0.36, 1)',
        'drawer-in': 'drawer-in 300ms cubic-bezier(0.22, 1, 0.36, 1)',
      },
      fontFamily: {
        mono: ['ui-monospace', "'SF Mono'", 'Menlo', 'Consolas', "'Liberation Mono'", 'monospace'],
      },
    },
  },
  plugins: [],
}
