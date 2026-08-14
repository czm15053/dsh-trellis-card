# dsh-trellis-card

**All-in-one** DeepSeek Harness（dsh）+ Trellis 集成插件——把两个能力合并成一个插件：

1. **Trellis 工作流注入**（原 `dsh-trellis`）：让 dsh 会话感知并推进 Trellis 任务流程
2. **Trellis Card 观察**（原 `dsh-trellis-bridge`）：把 dsh 活动实时投递到 Trellis Card 桌面卡片

装这一个插件，两个能力都有。

## 功能

### A. Trellis 工作流注入

| 功能 | dsh 事件 | 作用 |
|---|---|---|
| 会话上下文注入 | `agent/session-start` | 注入 workflow 面包屑 + 会话概览 |
| 任务上下文注入 | `subagent/start` | 子代理会话注入任务详情（prd/design/implement + JSONL 精选 spec/research） |
| Bash 上下文传播 | `tools/pre-execute` | 给 Bash 命令前缀 `export TRELLIS_CONTEXT_ID=<项目>` |
| 上下文预算控制 | — | 限制注入字节（32KB 总/8KB 文件） |

### B. Trellis Card 观察

| 功能 | dsh 事件 | 作用 |
|---|---|---|
| 活动投递 | `session/event` | 把会话开始/用户消息/工具调用投递到 Trellis Card |

纯注入器/观察者：从不阻断、改写或拒绝 dsh 决策。只在 Trellis 项目内激活。

## 安装

```bash
git clone https://github.com/czm15053/dsh-trellis-card.git
dsh plugin --profile web add link:/path/to/dsh-trellis-card
dsh plugin --profile headless add link:/path/to/dsh-trellis-card
```

装完重启 dsh。

## 从零开始

```bash
# 1. 装 dsh 和 Trellis
npm install -g @deepseek-ai/dsh
npm install -g @mindfoldhq/trellis

# 2. 配 DeepSeek key
echo 'DEEPSEEK_API_KEY: sk-你的key' >> ~/.dsh/.credentials.yaml

# 3. 克隆安装本插件
git clone https://github.com/czm15053/dsh-trellis-card.git
dsh plugin --profile web add link:$(pwd)/dsh-trellis-card

# 4. 初始化 Trellis 项目
cd /path/to/project
trellis init --codex

# 5. 启动 dsh 干活
dsh web
```

## 前提

- 项目需 `trellis init --codex`（或任意平台）初始化，生成 `.trellis/` + `.agents/skills/`
- dsh 会话的 cwd 必须是 Trellis 项目
- Trellis Card 观察需要本机装 Trellis Card 应用

## License

MIT
