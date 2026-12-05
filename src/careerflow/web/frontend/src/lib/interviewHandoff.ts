export interface InterviewJobMaterial {
  company: string
  target_role: string
  city: string
  salary: string
  education: string
  jd: string
}

type JobSource = {
  title?: unknown
  company?: unknown
  city?: unknown
  salary?: unknown
  education?: unknown
  jd?: unknown
}

function text(value: unknown): string {
  if (value == null) return ''
  if (typeof value !== 'string') throw new Error('岗位字段格式异常，请重新读取详情。')
  return value.trim()
}

export function jobMaterialFields(job: JobSource): InterviewJobMaterial {
  return {
    company: text(job.company),
    target_role: text(job.title),
    city: text(job.city),
    salary: text(job.salary),
    education: text(job.education),
    jd: text(job.jd),
  }
}

export function jobMarkdown(job: JobSource): string {
  const value = jobMaterialFields(job)
  return [
    '# 面试岗位材料',
    '',
    `- 公司：${value.company || '未填写'}`,
    `- 岗位：${value.target_role || '未填写'}`,
    `- 城市：${value.city || '未填写'}`,
    `- 薪资：${value.salary || '未填写'}`,
    `- 学历要求：${value.education || '未填写'}`,
    '',
    '## JD 原文',
    '',
    value.jd || '暂无 JD 原文',
    '',
  ].join('\n')
}

export function safeMarkdownFilename(job: JobSource): string {
  const value = jobMaterialFields(job)
  const raw = [value.company, value.target_role].filter(Boolean).join('-') || 'interview-jd'
  const cleaned = raw.replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 60)
  return `careerflow-jd-${cleaned || 'job'}.md`
}
