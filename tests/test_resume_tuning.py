"""Line-by-line adjustment of the uploaded resume."""

import json
from io import BytesIO
from unittest.mock import patch
from zipfile import ZipFile

import pytest
import yaml

from careerflow.ai import resume_tuning as tuning
from careerflow.ai.resume import _resume_html
from careerflow.db import get_db, insert_job
from careerflow.web.resume_docx import locked_lines, tuned_docx
from careerflow.web.resume_upload import docx_to_markdown

W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
ROWS = [
    "张三　　求职意向：AI 应用开发", "▌ 核心技能", "• 后端开发：熟悉 Python 与 FastAPI，完成 3 个项目",
    "• 数据存储：熟悉 PostgreSQL 的事务与索引设计", "▌ 项目经历", "客服中台 2026.01 – 2026.06",
    "• 审批流程：基于 PostgreSQL 实现幂等审批与退款账本",
]
RESUME = "\n\n".join(ROWS) + "\n"


def paragraph(text, bold=""):
    runs = f'<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">{bold}</w:t></w:r>' if bold else ""
    return f'<w:p><w:pPr><w:spacing w:after="40"/></w:pPr>{runs}<w:r><w:t xml:space="preserve">{text}</w:t></w:r></w:p>'


def word_file(extra=""):
    body = "".join(
        paragraph(row.split("：", 1)[1], row.split("：", 1)[0] + "：") if row.startswith("•") else paragraph(row)
        for row in ROWS
    )
    xml = (
        f'<?xml version="1.0"?><w:document xmlns:w="{W}" xmlns:w14="urn:w14" xmlns:mc="urn:mc" mc:Ignorable="w14">'
        f"<w:body>{body}{extra}<w:sectPr/></w:body></w:document>"
    )
    output = BytesIO()
    with ZipFile(output, "w") as archive:
        archive.writestr("[Content_Types].xml", "<Types/>")
        archive.writestr("word/document.xml", xml)
        archive.writestr("word/styles.xml", "<styles>原样</styles>")
    return output.getvalue()


def edit(state, **texts):
    return {**state, "lines": [{**row, "text": texts.get(row["id"], row["text"])} for row in state["lines"]]}


def test_lines_are_recognised_and_contact_details_are_not_sent():
    base = tuning.resume_lines(RESUME)
    assert [line["kind"] for line in base] == ["contact", "heading", "bullet", "bullet", "heading", "title", "bullet"]
    for text in (RESUME, "# 李四\n\n13800000000\n\n熟悉 Python 开发与测试工作，做过多个项目"):
        prompts = []
        with patch.object(tuning, "call_anthropic_text", side_effect=lambda p, *_: prompts.append(p) or '{"suggestions": []}'):
            tuning.suggest(tuning.new_state(text), tuning.resume_lines(text), {}, {})
        assert not any(secret in prompts[0] for secret in ("张三", "李四", "13800000000"))


@pytest.mark.parametrize(("new", "said", "problem", "note"), [
    ("熟悉 Python 与 FastAPI 服务开发，完成 3 个项目", "", "", ""),
    ("熟悉 Python 与 FastAPI，完成 5 个项目", "", "新增了数字 5", ""),
    ("熟悉 Python 与 FastAPI，完成 5 个项目", "其实是 5 个", "", "去掉了数字 3"),
    ("熟悉 Python 与 Kubernetes，完成 3 个项目", "", "新增了简历里没有的 Kubernetes", ""),
    ("熟悉 Python 与 PostgreSQL，完成 3 个项目", "", "", "请确认属实"),
    ("熟悉 Python 与 FastAPI，完成 5 个项目，用过 Redis", "其实是 5 个", "新增了简历里没有的 Redis", ""),
    ("精通分布式系统", "", "几乎整句重写", ""),
])
def test_rewrites_cannot_add_facts(new, said, problem, note):
    found, notes = tuning.check_rewrite(new, "熟悉 Python 与 FastAPI，完成 3 个项目", RESUME, said)
    assert found == problem
    assert note in "".join(notes)


def test_order_only_changes_inside_one_section():
    base, state = tuning.resume_lines(RESUME), tuning.new_state(RESUME)
    rows = state["lines"]
    swapped = [*rows[:2], rows[3], rows[2], *rows[4:]]
    assert [row["id"] for row in tuning.merge_edits(state, {"lines": swapped}, base)["lines"]][2:4] == ["L4", "L3"]
    with pytest.raises(tuning.TuningError, match="同一段经历"):
        tuning.merge_edits(state, {"lines": [*rows[:2], rows[6], *rows[3:6], rows[2]]}, base)
    with pytest.raises(tuning.TuningError, match="刷新"):
        tuning.merge_edits(state, {"lines": rows[:-1]}, base)


def test_word_export_keeps_the_layout_and_changes_only_the_confirmed_words():
    content = word_file()
    text = docx_to_markdown(content)
    base, state = tuning.resume_lines(text), tuning.new_state(text)
    assert locked_lines(content, text, base) == set()
    assert locked_lines(content, text + "改", base) is None
    state = edit(state, L3="• 后端开发：熟悉 Python 与 FastAPI 服务开发，完成 3 个项目")
    rows = state["lines"]
    rows[6]["hidden"] = True
    state["lines"] = [*rows[:2], rows[3], rows[2], *rows[4:]]

    result = tuned_docx(content, state, base)
    assert docx_to_markdown(result).split("\n\n")[2:] == [
        "• 数据存储：熟悉 PostgreSQL 的事务与索引设计", "• 后端开发：熟悉 Python 与 FastAPI 服务开发，完成 3 个项目",
        "▌ 项目经历", "客服中台 2026.01 – 2026.06\n",
    ]
    with ZipFile(BytesIO(result)) as archive:
        xml = archive.read("word/document.xml").decode()
        assert archive.read("word/styles.xml").decode() == "<styles>原样</styles>"
    assert '<w:b /></w:rPr><w:t xml:space="preserve">• 后端开发：</w:t>' in xml
    assert xml.count('w:after="40"') == 6
    assert 'xmlns:w14="urn:w14"' in xml
    assert docx_to_markdown(tuned_docx(content, tuning.new_state(text), base)) == text


def test_word_table_cells_that_cannot_be_written_are_reported():
    cell = "<w:tc><w:p><w:r><w:t>{}</w:t></w:r></w:p></w:tc>"
    content = word_file(f"<w:tbl><w:tr>{cell.format('语言能力')}{cell.format('英语六级，可以阅读技术文档')}</w:tr></w:tbl>")
    text = docx_to_markdown(content)
    base = tuning.resume_lines(text)
    assert locked_lines(content, text, base) == {base[-1]["id"]}


def test_exported_page_keeps_every_character_of_technical_names():
    line = "• 并发控制：落地 request_version / order_version 双版本，在临时库（rgtest_*）验收 **10** 并发"
    text = f"张三　　求职意向：开发\n\n▌ 项目\n\n{line}\n"
    html = _resume_html(tuning.to_markdown(tuning.new_state(text), tuning.resume_lines(text)))
    assert "落地 request_version / order_version 双版本，在临时库（rgtest_*）验收 <strong>10</strong> 并发" in html


API = "/api/jobs/job-1/resume/tuning"


@pytest.fixture
def tuned_web(web):
    content = word_file()
    folder = web.resume_dir
    folder.mkdir(parents=True)
    path = folder / "我的简历.md"
    path.write_text(docx_to_markdown(content), encoding="utf-8")
    path.with_suffix(".docx").write_bytes(content)
    web.config_path.write_text(
        yaml.safe_dump({"profile": {"resume_path": str(path)}, "ai": {"api_key": "test-key"}}), encoding="utf-8"
    )
    db = get_db(web.db_path)
    insert_job(db, {"id": "job-1", "title": "Agent 开发", "company": "星辰/科技", "jd": "熟悉 Python 服务开发",
                    "url": "https://www.zhipin.com/job_detail/1.html"})
    db.close()
    return web, path


def ask(web, path, body, answer):
    with patch.object(tuning, "call_anthropic_text", return_value=answer if answer is None else json.dumps(answer)) as call:
        return web.request(f"{API}/{path}", "POST", payload=body), call


def test_page_flow_from_proposal_to_word_file(tuned_web):
    web, _path = tuned_web
    first = web.request(API, "GET").json()
    assert first["has_word"] is True and first["suggestions"] == [] and first["groups"] == [["L3", "L4"]]

    better = "后端开发：熟悉 Python 与 FastAPI 服务开发，完成 3 个项目"
    answer = {"suggestions": [
        {"line": "L3", "text": better, "reason": "靠近岗位用词", "requirement": "熟悉 Python 服务开发"},
        {"line": "L4", "text": "数据存储：熟悉 PostgreSQL 与 MongoDB 的索引设计", "reason": "编造"},
        {"line": "L1", "text": "李四", "reason": "不能动姓名"},
    ], "gaps": ["熟悉 Kubernetes"]}
    reply, _ = ask(web, "suggest", {"focus": "突出后端"}, answer)
    data = reply.json()
    assert (data["added"], data["dropped"], data["round"], data["gaps"]) == (1, 2, 1, ["熟悉 Kubernetes"])
    assert data["suggestions"][0]["text"] == f"• {better}"
    # Nothing changes before the user decides.
    assert [row["text"] for row in data["lines"]] == [row["original"] for row in data["lines"]]

    reply, _ = ask(web, "revise", {"line": "L3", "instruction": "更短"}, {"text": "后端开发：熟悉 Python、FastAPI，完成 3 个项目"})
    waiting = reply.json()["suggestions"]
    assert len(waiting) == 1 and waiting[0]["requirement"] == "熟悉 Python 服务开发"

    lines = [{**row, "text": waiting[0]["text"]} if row["id"] == "L3" else row for row in data["lines"]]
    saved = web.request(API, "PUT", payload={"lines": lines, "decisions": {waiting[0]["id"]: "accepted"}})
    assert saved.status == 200
    state = web.request(API, "GET").json()
    assert state["suggestions"][0]["status"] == "accepted" and state["lines"][2]["text"] == waiting[0]["text"]

    word = web.request(f"{API}/word", "GET")
    assert word.status == 200 and "%2F" not in word.headers["content-disposition"]
    assert waiting[0]["text"] in docx_to_markdown(word.body)


def test_edit_made_while_ai_was_answering_wins(tuned_web):
    web, _path = tuned_web
    lines = web.request(API, "GET").json()["lines"]

    def answer(*_args):
        mine = [{**row, "text": "• 我自己刚写的一句"} if row["id"] == "L3" else row for row in lines]
        assert web.request(API, "PUT", payload={"lines": mine}).status == 200
        return json.dumps({"suggestions": [{"line": "L3", "text": "后端开发：熟悉 Python 与 FastAPI 开发，完成 3 个项目"}]})

    with patch.object(tuning, "call_anthropic_text", side_effect=answer):
        data = web.request(f"{API}/suggest", "POST", payload={}).json()
    assert data["suggestions"] == [] and data["lines"][2]["text"] == "• 我自己刚写的一句"


def test_replaced_resume_starts_over_and_word_needs_the_original(tuned_web):
    web, path = tuned_web
    lines = web.request(API, "GET").json()["lines"]
    web.request(API, "PUT", payload={"lines": [{**row, "hidden": row["id"] == "L4"} for row in lines]})
    path.write_text("# 张三\n\n## 技能\n\n- 熟悉 Go 语言与后端服务开发\n", encoding="utf-8")
    data = web.request(API, "GET").json()
    assert data["resume_replaced"] is True and data["has_word"] is False
    assert not any(row["hidden"] for row in data["lines"])
    refused = web.request(f"{API}/word", "GET")
    assert refused.status == 400 and "重新上传" in refused.json()["error"]


def test_problems_are_explained(tuned_web):
    web, path = tuned_web
    assert web.request("/api/jobs/none/resume/tuning", "GET").status == 404
    reply, _ = ask(web, "suggest", {}, None)
    assert reply.status == 400 and "再试一次" in reply.json()["error"]
    reply, call = ask(web, "revise", {"line": "L1", "instruction": "x"}, {"text": "李四"})
    assert reply.status == 400 and not call.called
    path.unlink()
    path.with_suffix(".docx").unlink()
    missing = web.request(API, "GET")
    assert missing.status == 400 and "上传" in missing.json()["error"]


def test_export_lays_out_exactly_what_the_user_confirmed(tuned_web):
    web, _path = tuned_web
    lines = web.request(API, "GET").json()["lines"]
    web.request(API, "PUT", payload={"lines": [{**row, "hidden": row["id"] == "L4"} for row in lines]})
    with patch("careerflow.ai.resume._render_pdf", side_effect=lambda _md, target: bool(target.write_bytes(b"%PDF-1.4"))), \
         patch("careerflow.ai.resume._render_png", return_value=False), \
         patch.object(tuning, "call_anthropic_text") as call:
        reply = web.request(f"{API}/export", "POST", payload={})
    assert reply.json() == {"success": True, "pdf_ready": True}
    call.assert_not_called()
    markdown = next(p for p in web.resume_dir.glob("*.md") if p != _path).read_text(encoding="utf-8")
    assert markdown.startswith("# 张三\n\n求职意向：AI 应用开发\n\n## 核心技能\n\n- 后端开发")
    assert "数据存储" not in markdown and "### 客服中台" in markdown


def test_upload_keeps_the_word_original_and_delete_removes_it(web):
    content = word_file()
    reply = web.upload("cv.docx", content)
    assert reply.status == 200, reply.body
    stored = list((web.data_dir).rglob("*.docx"))
    assert len(stored) == 1 and stored[0].read_bytes() == content
    assert web.request("/api/resume", "DELETE").status == 200
    assert not list((web.data_dir).rglob("*.docx"))
