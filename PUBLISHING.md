# 发布到 CodexHost 插件市场

本仓库是 `project-board` 插件的独立发布仓库。

## 1. 发布 GitHub Release

```bash
npm test
rm -f dist/project-board.zip
zip -r -q -X dist/project-board.zip \
  manifest.json README.md PUBLISHING.md page.mjs backend.mjs style.css \
  shared web assets \
  docs/icon.png docs/page.png docs/page-dark.png docs/view-options.png \
  docs/list-view.png docs/project-panel.png docs/harness docs/role-avatars
unzip -t dist/project-board.zip
gh release create v1.1.0 dist/project-board.zip \
  --repo liuxxxu/codexhost-project-board \
  --title "Project Board 1.1.0" \
  --notes "CodexHost Project Board extension."
```

每次 ZIP 内容变化都必须先递增 `manifest.json` 的 `version`。

## 2. 提交市场索引

在 [`BytePioneer-AI/codexhost-extensions-registry`](https://github.com/BytePioneer-AI/codexhost-extensions-registry) 使用 **Submit a Desktop extension** Issue Form，提交本仓库 URL：

```text
https://github.com/liuxxxu/codexhost-project-board
```

市场同步会优先读取最新稳定 Release 的 ZIP 资产。审核通过后，来源会写入 `sources.json`，`catalog.json` 每 30 分钟或手动同步更新。

## 3. 本地安装

也可以在 CodexHost「插件」中心直接导入 `dist/project-board.zip`。
