/** 选项文字与后端 collection/platforms/shixiseng_browser.py、executor/shixiseng.py 保持一致。 */
export const SHIXISENG_FILTERS = [
  { key: 'days', label: '每周到岗', options: ['1天', '2天', '3天', '4天', '5天', '6天及以上'] },
  { key: 'months', label: '实习时长', options: ['1个月', '2个月', '3个月', '3个月以上'] },
  { key: 'degree', label: '学历要求', options: ['大专', '本科', '硕士', '博士'] },
  { key: 'salary', label: '日薪（元/天）', options: ['100以下', '100-150', '150-200', '200-300', '300以上'] },
  { key: 'official', label: '转正机会', options: ['提供转正', '不提供转正', '面议'] },
  { key: 'enterprise', label: '企业', options: ['知名企业'] },
  { key: 'publish_time', label: '发布时间', options: ['一天内', '一周内', '一月内'] },
] as const

export const SHIXISENG_APPLY_FIELDS = [
  { key: 'report_time', label: '到岗时间', options: ['1周内', '2周内', '1个月内', '3个月内'] },
  { key: 'internship_time', label: '实习时长', options: ['3个月以内', '3-6个月', '6个月以上'] },
  { key: 'days', label: '每周出勤', options: ['1天', '2天', '3天', '4天', '5天', '6天'] },
] as const
