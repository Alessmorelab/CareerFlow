import { platformUsesGreetings } from '@/lib/platforms'
import type { Job } from '@/types/careerflow'

const DIRECT_NOTE = '会直接投出你存在实习僧上的简历（网站里选中的那份），不是定制简历。HR 查看前可以在实习僧撤回。'

/** 投递确认框的说明：两类平台投出去的东西不同，要让用户在确认前看清楚。 */
export function describeDelivery(jobs: Array<Job | undefined>, total: number): string {
  const known = jobs.filter((job): job is Job => Boolean(job))
  const direct = known.filter(job => !platformUsesGreetings(job.source_platform)).length
  const notes =
    known.length < total
      ? // 有些所选岗位不在当前页，无法按平台计数。
        ['BOSS 岗位会发送招呼语。', `实习僧岗位${DIRECT_NOTE}`]
      : [total > direct ? `${total - direct} 个岗位会发送招呼语。` : '', direct ? `${direct} 个实习僧岗位${DIRECT_NOTE}` : '']
  return [...notes, '岗位会逐个投递，受每日额度和发送时间窗口限制。'].filter(Boolean).join('\n')
}
