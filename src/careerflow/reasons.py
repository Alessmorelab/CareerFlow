"""What the short codes that end a task mean to the user.

``web/frontend/src/lib/reasons.ts`` holds the same table; a test keeps the two equal.
"""

REASON_LABELS = {
    "captcha": "平台要求完成验证码",
    "rate_limit": "平台提示访问太频繁",
    "blocked": "平台拦截了访问或账号异常",
    "login_required": "招聘平台没有登录或登录已失效",
    "browser_disconnected": "没有连接到 Chrome",
    "persistent_risk_lock": "安全冷却还没结束",
    "consecutive_errors": "连续多次发送失败",
    "consecutive_page_failures": "页面连续加载失败",
    "daily_search_page_limit": "今天的搜索页额度已用完",
    "daily_detail_page_limit": "今天的详情页额度已用完",
    "daily_platform_page_limit": "今天的页面访问总额度已用完",
    "daily_limit": "今天的投递额度已用完",
    "outside_window": "当前不在发送时间窗口内",
    "day_off": "今天抽中了随机休息日",
    "no_ready_jobs": "没有可以发送的岗位",
    "stopped": "已按要求停止",
    "user_stopped": "已按要求停止",
    "search_exhausted": "本轮搜索范围已完成",
    "no_new_jobs": "列表没有新增岗位",
    "search_page_not_advanced": "列表不再增长",
    "repeated_search_page": "列表页面重复",
    "low_yield": "城市新增量不足",
    "no_jobs_for_search": "搜索结果为空",
    "session_deadline": "已到会话截止时间",
    "timing_gap": "计时中断，需要人工确认",
    "persistence_error": "保存失败，需要检查",
    "collection_error": "采集异常，需要检查",
    "salary_decode_failed": "薪资解析失败",
    "service_restarted": "服务重启，等待恢复",
    "restart_retry_exhausted": "重启恢复次数已用完",
    "retry_exhausted": "自动恢复次数已用完",
    "clock_unreliable": "系统时间发生变化",
    "session_error": "会话运行失败",
    "list_load_unconfirmed": "列表尚未可靠加载",
    "no_valid_city": "没有能搜索的城市",
}


def reason_label(code: object, fallback: str = "遇到了没有预料到的情况") -> str:
    return REASON_LABELS.get(str(code or ""), fallback)
