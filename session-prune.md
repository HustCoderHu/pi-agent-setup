# 会话文件清理：死分叉（单一真源）

## 为什么会有死分叉

Escape 回退消息再重发、`/tree` 里换分支，都会在**同一个** jsonl 里留下旁支（`id`/`parentId` 树）。pi 1.7.0 的 `SessionManager` 只有 `branch()`/`resetLeaf()`，源码注释写明条目「cannot be modified or deleted」，所以没有内置清理命令。

## 用法

脚本按当前 leaf 重写文件：`scripts/pi-session-prune.mjs`。

```bash
# 先看报告（默认 dry-run，不改文件）
node scripts/pi-session-prune.mjs ~/.pi/agent/sessions/--D--docs-github_repo-LLM--

# 确认后真改（自动备份为 <文件>.bak.<时间戳>）
node scripts/pi-session-prune.mjs ~/.pi/agent/sessions/--D--docs-github_repo-LLM-- --write

# 只清小的：保留条目数 > 10 的废弃大分支
node scripts/pi-session-prune.mjs <会话目录> --max-dead 10 --write

# 指定停在哪个条目（默认文件最后一行，也是 pi 加载时的 leaf）
node scripts/pi-session-prune.mjs <file.jsonl> --keep <entryId> --write
```

## 要点

- 模型上下文只走当前分支，死分叉本来就不进上下文 —— 实测 19 个真实会话裁剪前后 `buildSessionContext()` 输出逐字节相同，**不改变模型看到的历史**，省的是文件体积（实测 1.25 MB / 13.8%）和 `/tree` 的清爽度。
- 改写前先关掉正在用该会话的 pi 进程，否则内存里的旧树会写回去。
- 保留条目按原始行写回；`compaction.firstKeptEntryId` 落在待删分支上时会拒绝改写；指向被删条目的 `context_edit`/`label` 会被丢弃并在报告里列出。

## 上游为什么一直没有这个功能

1.7.0 仍然 `CURRENT_SESSION_VERSION = 3`，`dist/` 里搜不到 `tombstone` / `deleteBranch` / `pop`：

- issue [#5366](https://github.com/earendil-works/pi/issues/5366) Support delete branches in session tree —— 维护者 badlogic 2026-06-04 回：可以用 tombstone 方案，但当时在重构、不想动 session 格式，"possibly in the future"，之后再无下文
- issue [#10420](https://github.com/earendil-works/pi/issues/10420) Add leaf-only `pop` to sessions —— 提出只删无子节点的 leaf，正是 Escape 回退的场景
- PR [#9615](https://github.com/earendil-works/pi/pull/9615) `/forget ... --hard` —— 思路与本脚本一致（把会话重写为保留路径），未合并
- issue [#8883](https://github.com/earendil-works/pi/issues/8883) 中文同诉求，被标 duplicate

这些都被项目「新贡献者 issue/PR 自动关闭」策略关掉了，所以 status 是 `closed` 而非「已实现」。
