"""A small stand-in for BOSS直聘 and for an OpenAI-compatible AI service. Nothing leaves this computer."""

import json
import re
import ssl
import subprocess
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from socketserver import TCPServer
from urllib.parse import parse_qs, urlsplit

GREETING = "您好，我做过两个 Python 后端项目，负责接口开发和数据库设计，和岗位要求比较接近，方便的话想进一步了解团队目前的工作内容。"
SUGGESTED_REPLY = "您好，我下周一就可以到岗，每周能保证五天。"
TUNED_LINE = "订单系统：负责 Python 接口开发和 MySQL 数据库设计"
HR_QUESTION = "你好，请问最快什么时候能到岗？"
JOBS = {
    "e2e-python": {"title": "Python 后端开发", "company": "星辰演示科技", "salary": "15-25K", "hr": "陈演示"},
    "e2e-test": {"title": "Python 测试开发", "company": "远山演示数据", "salary": "14-22K", "hr": "林演示"},
}
JD = "岗位职责：使用 Python 开发后端接口，维护数据库。任职要求：熟悉 Python 和 SQL，有实际项目经验。"


class _Server(ThreadingHTTPServer):
    daemon_threads = True

    def server_bind(self):
        # Without the lookup of this computer's name, which is slow on some Macs.
        TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:2]

    def __enter__(self):
        self.thread = threading.Thread(target=self.serve_forever, daemon=True)
        self.thread.start()
        return self

    def __exit__(self, *_error):
        self.shutdown()
        self.server_close()

    @property
    def port(self):
        return self.server_address[1]


class _Handler(BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def body(self):
        return json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")

    def answer(self, content, content_type="text/html; charset=utf-8", status=200):
        data = content.encode()
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


class FakeBoss(_Server):
    """The pages CareerFlow reads and clicks, with the class names the real site uses."""

    def __init__(self, folder: Path):
        super().__init__(("127.0.0.1", 0), _BossHandler)
        self.signed_in = False
        self.messages: dict[str, list[dict]] = {}
        self.visited: list[str] = []
        certificate, key = folder / "cert.pem", folder / "key.pem"
        subprocess.run(
            ["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=www.zhipin.com",
             "-keyout", str(key), "-out", str(certificate)], check=True, capture_output=True,
        )
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(certificate, key)
        self.socket = context.wrap_socket(self.socket, server_side=True)

    def sent(self, job_id):
        return [item["text"] for item in self.messages.get(job_id, []) if item["sender"] == "me"]

    def receive(self, job_id, text):
        self.messages[job_id].append({"sender": "hr", "text": text})


class _BossHandler(_Handler):
    def page(self, title, body, script=""):
        account = (
            '<li class="nav-figure"><a ka="header-username">演示用户</a></li>' if self.server.signed_in
            else '<a class="btn-sign">登录/注册</a>'
        )
        self.answer(
            f'<!doctype html><html><head><meta charset="utf-8"><title>{title}</title></head>'
            f'<body data-fake-boss="1"><nav>{account}</nav>{body}<script>{script}</script></body></html>'
        )

    def do_GET(self):
        url = urlsplit(self.path)
        self.server.visited.append(url.path)
        if url.path == "/web/geek/job":
            cards = "".join(
                f'<li class="job-card-wrap"><div class="job-card-box"><a class="job-name" href="/job_detail/{job_id}.html">'
                f'{job["title"]}</a><span class="job-salary">{job["salary"]}</span><ul class="tag-list"><li>1-3年</li>'
                f'<li>本科</li></ul><span class="boss-name">{job["company"]}</span>'
                f'<span class="company-location">北京·海淀区</span></div></li>'
                for job_id, job in JOBS.items()
            )
            self.page("Python招聘 - BOSS直聘", f'<div class="search-job-result"><ul class="job-list-box">{cards}</ul></div>')
        elif match := re.fullmatch(r"/job_detail/([\w-]+)\.html", url.path):
            self.job_page(match[1])
        elif url.path == "/web/geek/chat":
            self.chat_page(parse_qs(url.query).get("id", [""])[0])
        elif url.path == "/messages":
            self.answer(json.dumps(self.server.messages, ensure_ascii=False), "application/json")
        else:
            self.page("BOSS直聘", "<main>首页</main>")

    def do_POST(self):
        # Chrome's own background requests arrive here too.
        if self.path == "/send" and self.server.signed_in:
            body = self.body()
            self.server.messages.setdefault(body["id"], []).append({"sender": "me", "text": body["text"]})
            self.answer("{}", "application/json")
        else:
            self.answer("{}", "application/json", 403)

    def job_page(self, job_id):
        job = JOBS[job_id]
        chat = f"/web/geek/chat?id={job_id}"
        button = f'<a class="btn btn-startchat" ka="job_detail_chat" href="{chat}">立即沟通</a>' if self.server.signed_in else ""
        self.page(
            f'{job["title"]}_{job["company"]}招聘-BOSS直聘',
            f'<div class="job-primary"><div class="info-primary"><div class="name"><h1>{job["title"]}</h1>'
            f'<span class="salary">{job["salary"]}</span></div><p class="tag-list"><span>1-3年</span><span>本科</span></p>'
            f'{button}</div></div><div class="job-detail"><div class="job-sec-text">{JD}</div>'
            f'<div class="job-boss-info"><h2 class="name">{job["hr"]}</h2><span class="boss-active-time">今日活跃</span></div>'
            f'<div class="sider-company"><div class="company-info"><a>{job["company"]}</a></div></div></div>',
        )

    def chat_page(self, job_id):
        if job_id in JOBS:
            self.server.messages.setdefault(job_id, [])
        self.page("沟通 - BOSS直聘", '<ul id="list"></ul><div class="chat-conversation"></div>', _CHAT_SCRIPT.replace(
            "__JOBS__", json.dumps(JOBS, ensure_ascii=False)).replace("__OPEN__", json.dumps(job_id)))


_CHAT_SCRIPT = """
const jobs = __JOBS__; let open = __OPEN__;
const make = (tag, name, text) => { const el = document.createElement(tag); if (name) el.className = name; if (text) el.textContent = text; return el; };
async function draw() {
  const all = await (await fetch('/messages')).json();
  const list = document.querySelector('#list'); list.replaceChildren();
  for (const [id, messages] of Object.entries(all)) {
    const job = jobs[id], last = messages.at(-1);
    const row = make('li', '', ''); row.setAttribute('role', 'listitem');
    const content = make('div', 'friend-content' + (id === open ? ' selected' : ''));
    const box = make('div', 'name-box');
    box.append(make('span', 'name-text', job.hr), make('span', '', job.company), make('span', '', '招聘经理'));
    content.append(box);
    if (last) {
      if (last.sender === 'me') content.append(make('i', 'message-status status-delivery'));
      content.append(make('span', 'last-msg-text', last.text));
    }
    content.addEventListener('click', () => { open = id; draw(); });
    row.append(content); list.append(row);
  }
  const chat = document.querySelector('.chat-conversation');
  if (!jobs[open]) return;
  const record = make('div', 'chat-record');
  for (const message of all[open] || []) {
    const item = make('div', 'message-item ' + (message.sender === 'me' ? 'item-myself' : 'item-friend'));
    item.append(make('div', 'text', message.text)); record.append(item);
  }
  if (chat.dataset.open === open) { chat.querySelector('.chat-record').replaceWith(record); return; }
  chat.dataset.open = open;
  const input = make('div', 'chat-input'); input.id = 'chat-input'; input.contentEditable = 'true';
  input.style.cssText = 'min-height:60px;border:1px solid';
  const button = make('button', 'btn-send disabled', '发送');
  input.addEventListener('input', () => button.classList.toggle('disabled', !input.textContent.trim()));
  button.addEventListener('click', async () => {
    const text = input.textContent.trim(); if (!text) return;
    input.textContent = ''; button.classList.add('disabled');
    await fetch('/send', {method: 'POST', body: JSON.stringify({id: open, text})}); draw();
  });
  chat.replaceChildren(make('div', 'chat-title', jobs[open].company + ' ' + jobs[open].title), record, input, button);
}
draw();
"""


class FakeAI(_Server):
    def __init__(self):
        super().__init__(("127.0.0.1", 0), _AIHandler)
        self.prompts: list[str] = []


class _AIHandler(_Handler):
    def do_GET(self):
        self.answer(json.dumps({"data": [{"id": "demo-model"}]}), "application/json")

    def do_POST(self):
        prompt = self.body()["messages"][-1]["content"]
        self.server.prompts.append(prompt)
        if "招聘匹配评估员" in prompt:
            part = {"evidence": "简历里有两个 Python 后端项目"}
            text = json.dumps({
                "role_summary": "开发后端接口", "core_duties": {**part, "score": 36},
                "transferable_evidence": {**part, "score": 22}, "hard_requirements": {**part, "score": 15},
                "tools_industry": {**part, "score": 8}, "practical_fit": {**part, "score": 10},
                "caps": [], "hard_gaps": [], "reason": "核心职责吻合", "missing": "",
            }, ensure_ascii=False)
        elif '"suggestions"' in prompt:
            line = re.search(r"\[(\w+)\] 订单系统", prompt)[1]
            text = json.dumps({"suggestions": [
                {"line": line, "text": TUNED_LINE, "reason": "岗位要求 Python", "requirement": "熟悉 Python"},
            ], "gaps": []}, ensure_ascii=False)
        elif "请评估以下" in prompt:
            text = json.dumps({"avg": 9, "critique": ""})
        elif "写一条在" in prompt:
            text = GREETING
        else:
            text = SUGGESTED_REPLY
        self.answer(json.dumps({
            "choices": [{"index": 0, "finish_reason": "stop", "message": {"role": "assistant", "content": text}}],
        }, ensure_ascii=False), "application/json")
