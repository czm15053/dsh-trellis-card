# dsh-trellis-card

**Trellis Card bridge for DeepSeek Harness（dsh）**——纯观察者插件，把 dsh 的会话/工具活动转发到 Trellis Card 桌面卡片显示。

## 功能

| 功能 | dsh 事件 | 作用 |
|---|---|---|
| 会话开始 | `session/event` | 投递到 Trellis Card |
| 用户消息 | `session/event` | 投递用户 prompt |
| 工具调用 | `session/event` | 投递工具名 + 命令 |
| 会话结束 | `session/event` | 投递 Stop |

纯观察者：从不阻断、改写或注入 dsh 决策。只在 Trellis 项目内激活。

> 注：dsh 使用 Trellis **工作流**（创建/推进任务）由 Trellis 官方支持（`trellis init --dsh`）。本插件只负责把 dsh 活动**显示到 Trellis Card**。

## 安装

```bash
git clone https://github.com/czm15053/dsh-trellis-card.git
dsh plugin --profile web add link:/path/to/dsh-trellis-card
dsh plugin --profile headless add link:/path/to/dsh-trellis-card
```

装完重启 dsh。

## 前提

- 本机装 Trellis Card 应用（观察端）
- dsh 会话的 cwd 是 Trellis 项目

## License

MIT
