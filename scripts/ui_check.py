"""用 Playwright 打开本地 DSH Web GUI，检查 dsh-tasknotes-graph 插件的入口、关系图、详情面板。

按顺序截图到 screenshots/，并在控制台打印关键状态与浏览器错误。
"""

from __future__ import annotations

import json
import pathlib
import sys
import time

from playwright.sync_api import sync_playwright

URL = "http://127.0.0.1:3080"
OUT = pathlib.Path(__file__).resolve().parent.parent / "screenshots"
TOKEN_PATH = OUT / "tasknotes-token.txt"


def main() -> int:
	OUT.mkdir(parents=True, exist_ok=True)
	console_errors: list[str] = []
	page_errors: list[str] = []

	with sync_playwright() as p:
		browser = None
		for channel in ("msedge", "chrome", None):
			try:
				browser = p.chromium.launch(channel=channel) if channel else p.chromium.launch()
				print("launched channel:", channel)
				break
			except Exception as error:  # noqa: BLE001 - 逐个尝试本机已装浏览器
				print("launch failed:", channel, str(error).splitlines()[0])
		if browser is None:
			raise SystemExit("no browser available")
		context = browser.new_context(viewport={"width": 1500, "height": 950}, locale="zh-CN")
		page = context.new_page()
		page.on("console", lambda message: console_errors.append(message.text) if message.type == "error" else None)
		page.on("pageerror", lambda error: page_errors.append(str(error)))

		page.goto(URL, wait_until="domcontentloaded")
		page.wait_for_timeout(6000)
		page.screenshot(path=str(OUT / "01-home.png"))

		entry = page.locator("button[title='任务关系']")
		print("entry count:", entry.count())
		if entry.count() == 0:
			print("PAGE_TEXT_HEAD:", page.inner_text("body")[:400])
			context.close()
			browser.close()
			return 1

		entry.first.click()
		page.wait_for_timeout(2500)
		page.screenshot(path=str(OUT / "02-panel.png"))
		print("after open url:", page.url)

		# token 未配置时显示引导面板；如果本地存了 token 就填进去。
		token_input = page.locator("input[placeholder='粘贴 TaskNotes API token']")
		if token_input.count() > 0 and TOKEN_PATH.exists():
			token_input.fill(TOKEN_PATH.read_text(encoding="utf-8").strip())
			page.get_by_role("button", name="保存并连接").click()
			page.wait_for_timeout(4000)
			page.screenshot(path=str(OUT / "03-connected.png"))

		print("panel text:", page.inner_text("body").replace("\n", " | ")[:600])

		# 点击第一个图节点
		node = page.locator("svg.tng-graph circle").first
		if node.count() > 0:
			node.click(force=True)
			page.wait_for_timeout(2500)
			page.screenshot(path=str(OUT / "04-task-detail.png"))

		print("CONSOLE_ERRORS:", json.dumps(console_errors[-12:], ensure_ascii=False))
		print("PAGE_ERRORS:", json.dumps(page_errors[-8:], ensure_ascii=False))
		context.close()
		browser.close()
	return 0


if __name__ == "__main__":
	sys.exit(main())
