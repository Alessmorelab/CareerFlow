import { cn } from '@/lib/utils'

interface BrandLogoProps {
  className?: string
  size?: number
}

/** 品牌标：蓝色圆角方块里一只信封，对应“投递”这件事本身。与 public/favicon.svg 保持一致。 */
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
      <rect width="36" height="36" rx="9" className="fill-primary-solid" />
      <rect x="8.5" y="11" width="19" height="14" rx="3" stroke="#fff" strokeWidth="2" />
      <path
        d="m9.8 12.6 6.7 5.3a2.4 2.4 0 0 0 3 0l6.7-5.3"
        stroke="#fff"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
