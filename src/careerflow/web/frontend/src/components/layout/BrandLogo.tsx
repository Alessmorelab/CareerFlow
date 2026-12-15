import { cn } from '@/lib/utils'

interface BrandLogoProps {
  className?: string
  size?: number
}

/** 品牌标：邮政绿方块里一只信封，对应“投递”这件事本身。 */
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
      <rect width="36" height="36" rx="6" className="fill-primary" />
      <rect
        x="8.5"
        y="11.5"
        width="19"
        height="13"
        rx="1.5"
        className="stroke-primary-foreground"
        strokeWidth="2.2"
      />
      <path
        d="M9.5 12.5 18 19l8.5-6.5"
        className="stroke-primary-foreground"
        strokeWidth="2.2"
        strokeLinejoin="round"
      />
    </svg>
  )
}
