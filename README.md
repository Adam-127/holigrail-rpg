# 单人圣杯战争

本机运行的文字跑团 Demo。你扮演御主周槐，与历史英灵张衡在上海调查另一个御主的动向。证据、交涉和资源会打开不同的路线，调查失手后对手仍会推进自己的计划。

## 启动

需要 Node.js 24.4 或更高版本。

```sh
npm ci
npm start
```

浏览器打开 http://127.0.0.1:4317。可以直接选择页面上的行动。启用 DeepSeek 后，可以自由输入行动，由模型提议检定、选择 NPC 行动，并编排已公开的叙述事件。把 `.env.example` 复制为 `.env.local`，填入你自己的 `DEEPSEEK_API_KEY` 和所用的 `DEEPSEEK_MODEL`，然后重启。模型配置见 [DeepSeek API 文档](https://api-docs.deepseek.com/)。

行动结算后自动保存。刷新同一浏览器会恢复当前战局，存档默认保存在本机 `.local/game.sqlite`。可用 `HOLIGRAIL_SAVE_PATH` 和 `HOLIGRAIL_PORT` 指定存档和监听端口。

## 终端与验证

```sh
npm run play:terminal
npm run check
npm test
```

终端退出时会给出续玩的存档编号。每种行动集中声明可选条件、预检和结算。规则引擎读取该局的场景和角色，统一处理骰子与时钟。SQLite 在同一事务里保存状态和事件。测试使用受控骰源及模型响应走过这套接口。
