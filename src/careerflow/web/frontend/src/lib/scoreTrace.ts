/** Why the scorer lowered a score, keyed by the cap names stored in the score trace. */
export const SCORE_CAP_LABELS: Record<string, string> = {
  technical_required: '有硬技术缺口，分数封顶',
  sales_acquisition_core: '核心是销售获客，分数封顶',
  weak_core_transfer: '核心经验迁移弱，分数封顶',
}

export function scoreCapLabel(cap: string): string {
  return SCORE_CAP_LABELS[cap] || cap
}
