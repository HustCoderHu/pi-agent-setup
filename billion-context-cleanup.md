# billion-context 清理记录（迁往 pi-vcc）

2026-12-09, 在 Windows 上把 `billion-context`(bili 0.1.219) 从 pi(1.7.0) 卸载, 换成 `@sting8k/pi-vcc`(0.13.1). 原因: 两者都接管 pi 的 `session_before_compact` 与 `/compact`, 同一个压缩位只能有一个 owner, 否则互相打架. 本文件记录实测的清理与迁移步骤、坑, 供换机器或回滚参考.

## 先搞清代价: bili 数据不可逆

- bili 把会话原文压在自己的数据目录, pi 会话文件里只留占位. 卸载后它的 `decompress` / `acp_retrieve` / `search_context` 全部消失, 被压内容再也取不回.
- pi 自身的 session JSONL 是完整的. pi-vcc 的 `vcc_recall` 读的是 pi session 文件, 所以历史会话内容不受影响; 失效的只是 bili 那套独立索引.
- 结论: 卸载前, 要么确认旧会话不再需要, 要么先导出/归档.

## 0. 前置(趁 bili 还能跑)

需要保留的会话先导出:

```bash
bili sessions ls                                     # 列会话
bili export <session-id> --full --output handoff.md  # 或 --jsonl
```

## 1. 摘除 pi 扩展

```bash
pi remove npm:billion-context      # 或 bili plugin remove pi, 等价
```

只改 `~/.pi/agent/settings.json` 的 `packages`, **不删** pi 托管的 npm 副本(见第 4 节). 跑完 `pi list` 应不再有 bili.
注意: 当前已运行的 pi 进程内存里仍加载着 bili, 改配置不卸载, 必须重启 pi 才真正卸载.

## 2. 卸载全局 CLI

```bash
volta uninstall billion-context
```

坑: 本机 bili 的 CLI 由 **Volta** 管理(`~/AppData/Local/Volta`), 不是普通 `npm -g`; 本机 `npm root -g` 在 `D:\...`, `npm uninstall -g billion-context` 找不到它. 旧文档里的 `npm uninstall -g` 不适用.

## 3. 归档会话数据(删之前)

bili 数据目录(本机):

```
E:/docs/github_repo/LLM/billion-context/
  sessions/      # 会话索引, 约 130M
  state/         # bili.log
  index.db       # 另一个库
```

最省事的归档 = 改名, 不立即删:

```bash
cd E:/docs/github_repo/LLM/billion-context
mv sessions "sessions.old-$(date +%Y%m%d-%H%M%S)"
```

实测在 pi 仍运行时改名能成功(文件句柄未长期占用), 但当前进程内存里的 bili 下次压缩可能重建一个空的 `sessions/`; 反正要重启换 pi-vcc, 可忽略.

## 4. 清理残留(退出 bili 之后)

```bash
# pi 托管副本(plugin remove 不删), 约 10M
rm -rf "C:/Users/<你>/.pi/agent/npm/node_modules/billion-context"
# bili 自己的 settings 备份
rm -f  "C:/Users/<你>/.pi/agent/settings.json.bili-bak" "C:/Users/<你>/.pi/agent/settings.json.bili-last"
# 配置
rm -rf "C:/Users/<你>/.config/billion-context"
# 数据(确认归档不再需要后)
rm -rf "E:/docs/github_repo/LLM/billion-context"
```

坑: 若做过存储迁移, `<dataDir>` / `<stateDir>` 里可能有 junction / symlink, 先 `rmdir` 掉链接再删, **别顺着链接删真实数据**.

## 5. 装 pi-vcc

```bash
pi install npm:@sting8k/pi-vcc
```

配置在 `~/.pi/agent/pi-vcc-config.json`(本机已 symlink 回本仓库, 见 [`deployment.md`](deployment.md)). 默认 `overrideDefaultCompaction: true`, 接管 `/compact` 与自动压缩. `compaction.enabled` 保持 `true` 作 pi core 兜底.

## 6. 验证

```bash
pi list                 # 只有 pi-subagents + pi-vcc
which bili              # 无输出
```

- 无 `bili` / `bili start` 进程: `Get-CimInstance Win32_Process | ? CommandLine -match 'billion'`
- 重启 pi 后 `vcc_recall` 工具可用, 即 pi-vcc 已加载
- 新会话 `/pi-vcc` 手动压一次, 再 `vcc_recall` 检索

## 坑汇总

1. 两个副本: Volta 全局 CLI + pi 托管 npm 包. `plugin remove` 只摘 settings 里的登记, 两者要分别清.
2. `bili start` 独立代理进程不由 `plugin remove` 停止, 要另外 kill.
3. 改 settings 不会卸载内存里的扩展, 必须重启 pi.
4. 数据删除不可逆; pi 自身 session 完整, pi-vcc recall 不依赖 bili 数据.
