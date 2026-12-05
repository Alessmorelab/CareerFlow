import { cn } from '@/lib/utils'

interface BrandLogoProps {
  className?: string
  size?: number
}

export function BrandLogo({ className, size = 24 }: BrandLogoProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 36 36"
      fill="none"
      aria-hidden="true"
      className={cn('shrink-0', className)}
    >
      <defs>
        <linearGradient id="careerflow-brand-gradient" x1="2" y1="2" x2="34" y2="34" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#2952E3" />
          <stop offset="100%" stopColor="#0EA5E9" />
        </linearGradient>
      </defs>
      <rect width="36" height="36" rx="10" fill="url(#careerflow-brand-gradient)" />
      <path
        d="M10 13.5C10 11.567 11.567 10 13.5 10H24.5C25.328 10 26 10.672 26 11.5C26 12.328 25.328 13 24.5 13H13.5C13.224 13 13 13.224 13 13.5V22.5C13 22.776 13.224 23 13.5 23H20.5C21.328 23 22 23.672 22 24.5C22 25.328 21.328 26 20.5 26H13.5C11.567 26 10 24.433 10 22.5V13.5Z"
        fill="white"
      />
      <path
        d="M17.5 16.5H25.5L22.5 13.5M25.5 16.5L22.5 19.5"
        stroke="white"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
