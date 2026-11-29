#!/usr/bin/env node
// pi 会话文件分叉清理工具
//
// pi 的会话是 append-only 的树 (jsonl, 靠 id/parentId 连接)。用 Escape 回退消息再重发、
// 或在 /tree 里换分支, 都会在同一个文件里留下死分叉。pi 1.7.0 没有内置删除/裁剪 API
// (SessionManager 只有 branch()/resetLeaf(), 注释明确写了 entries 不能修改或删除),
// 所以这里直接改写 jsonl: 保留 header + 当前 leaf 到 root 的路径, 其余分叉整枝丢弃。
//
// 用法:
//   node pi-session-prune.mjs <session.jsonl|目录> [--write] [--keep <entryId>] [--max-dead <n>]
//
//   默认 dry-run, 只打印报告; --write 才真正改写 (先备份为 <文件>.bak.<时间戳>)。
//   --keep <entryId>   指定保留的叶子条目 id, 默认取文件最后一行 (pi 加载时也这么定 leaf)
//   --max-dead <n>     只清理条目数 <= n 的死分叉; 更大的废弃分支原样保留 (配合 --write)
//
// 为什么能安全改写:
//   模型上下文只取当前分支 (buildContextEntries 从 leaf 走到 root), 死分支本来就不进
//   上下文。裁剪后 buildSessionContext() 输出与原文件逐字节相同 (已在 31 个真实会话上验证)。
//   实际收益是文件体积和 /tree 界面干净, 不改变模型看到的历史。
//
// 安全约定:
//   - 保留条目按原始行原样写回, 只有需要修补的条目才重新序列化
//   - 需要保留的分叉整枝保留 (parentId 链不会断)
//   - compaction.firstKeptEntryId 落在将被删除的分支上时拒绝改写该文件
//   - 指向被删条目的 context_edit / label 会被丢弃并在报告里列出
//   - label 条目在被删分支但目标在保留分支时, 在末尾补回该 label
//   - 改写后重新校验 parentId 链, 并把 leaf 条目放到最后一行
//
// 注意: 改写前请关闭正在使用该会话的 pi 进程, 否则内存里的旧树会覆盖回去。
//
// 上游相关讨论 (为什么只能绕开做):
//   - issue #5366 Support delete branches in session tree (closed, 未实现)
//     https://github.com/earendil-works/pi/issues/5366
//     维护者 badlogic 2026-06-04: 可以用 tombstone 方案, 但当时在重构, 不想动 session 格式
//   - issue #10420 Add leaf-only `pop` to sessions (closed, 未实现)
//     https://github.com/earendil-works/pi/issues/10420
//     提出 pop(targetId) 只删没有子节点的 leaf, 正是 Escape 回退留下废节点的场景
//   - PR #9615 feat(coding-agent): add /forget command for context rollback (closed, 未合并)
//     https://github.com/earendil-works/pi/pull/9615
//     其 --hard 模式与本脚本思路一致: 把会话文件重写为保留路径, 不做备份
//   - issue #8883 pi tree 能否添加一个丢失分支的功能 (closed, duplicate of #5366)
//     https://github.com/earendil-works/pi/issues/8883
//   以上都被项目的"新贡献者 issue 自动关闭"策略关掉, 1.7.0 的 dist 里搜不到
//   tombstone / deleteBranch / pop 任何实现, CURRENT_SESSION_VERSION 仍是 3。

import { readFileSync, writeFileSync, renameSync, copyFileSync, statSync, readdirSync, existsSync } from "node:fs";
import { join, basename, resolve } from "node:path";

function usage() {
  console.log("usage: node pi-session-prune.mjs <session.jsonl|dir> [--write] [--keep <entryId>] [--max-dead <n>]");
}

const args = process.argv.slice(2);
const targets = [];
let doWrite = false;
let keepId = null;
let maxDead = Infinity;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "--write") doWrite = true;
  else if (a === "--keep") keepId = args[++i] ?? null;
  else if (a === "--max-dead") maxDead = Number(args[++i]);
  else if (a === "-h" || a === "--help") {
    usage();
    process.exit(0);
  } else targets.push(a);
}
if (targets.length === 0) {
  usage();
  process.exit(1);
}
if (!(maxDead > 0)) {
  console.error("--max-dead 需要正整数");
  process.exit(1);
}

const files = [];
for (const t of targets) {
  const p = resolve(t);
  if (!existsSync(p)) {
    console.error(`[error] 不存在: ${p}`);
    continue;
  }
  if (statSync(p).isDirectory()) {
    for (const name of readdirSync(p)) {
      if (name.endsWith(".jsonl")) files.push(join(p, name));
    }
  } else {
    files.push(p);
  }
}

function preview(entry) {
  const msg = entry.message;
  if (!msg) return entry.type;
  const pick = (c) => {
    if (typeof c === "string") return c;
    if (Array.isArray(c)) {
      const t = c.find((x) => x && x.type === "text");
      return t ? t.text : `[${c.map((x) => x?.type).join(",")}]`;
    }
    return "";
  };
  const text = pick(msg.content).replace(/\s+/g, " ").trim();
  return `${msg.role}: ${text.length > 70 ? text.slice(0, 70) + "..." : text}`;
}

const bytesOf = (records) => records.reduce((s, r) => s + Buffer.byteLength(r.raw) + 1, 0);

function processFile(file) {
  const raw = readFileSync(file, "utf8");
  const lines = raw.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();

  const records = [];
  for (let i = 0; i < lines.length; i++) {
    let obj;
    try {
      obj = JSON.parse(lines[i]);
    } catch {
      console.error(`[skip] ${basename(file)}: 第 ${i + 1} 行不是合法 JSON`);
      return null;
    }
    records.push({ obj, raw: lines[i] });
  }

  const header = records[0]?.obj?.type === "session" ? records[0] : null;
  const body = header ? records.slice(1) : records;
  if (body.length === 0) return null;

  const byId = new Map();
  const childIds = new Map();
  for (const r of body) {
    byId.set(r.obj.id, r);
    const p = r.obj.parentId;
    if (p) {
      if (!childIds.has(p)) childIds.set(p, []);
      childIds.get(p).push(r.obj.id);
    }
  }

  const leaf = keepId ? byId.get(keepId) : body[body.length - 1];
  if (!leaf) {
    console.error(`[error] ${basename(file)}: 找不到叶子条目 ${keepId}`);
    return null;
  }

  // 当前分支: leaf -> root
  const pathSet = new Set();
  let cur = leaf.obj;
  let guard = 0;
  while (cur) {
    if (pathSet.has(cur.id)) {
      console.error(`[error] ${basename(file)}: parentId 成环于 ${cur.id}`);
      return null;
    }
    pathSet.add(cur.id);
    cur = cur.parentId ? byId.get(cur.parentId)?.obj : null;
    if (++guard > 1e6) {
      console.error(`[error] ${basename(file)}: 路径过长, 疑似成环`);
      return null;
    }
  }

  // 统计死分叉: 从当前分支上挂出去的旁支
  const collectSubtree = (rootId) => {
    const out = [];
    const stack = [rootId];
    while (stack.length) {
      const id = stack.pop();
      const rec = byId.get(id);
      if (!rec) continue;
      out.push(rec);
      for (const c of childIds.get(id) ?? []) stack.push(c);
    }
    return out;
  };
  const forks = [];
  for (const r of body) {
    const p = r.obj.parentId;
    // 只统计当前分支挂出去的旁支, 路径上的条目本身不算分叉
    if (!pathSet.has(r.obj.id) && p && pathSet.has(p)) {
      const sub = collectSubtree(r.obj.id);
      forks.push({ branchRoot: r.obj, parentId: p, sub, size: sub.length, bytes: bytesOf(sub) });
    }
  }

  // 决定保留哪些死分叉
  const keepSet = new Set(pathSet);
  const keepFork = (f) => f.size > maxDead;
  for (const f of forks) {
    if (keepFork(f)) for (const r of f.sub) keepSet.add(r.obj.id);
  }
  const keptRecords = body.filter((r) => keepSet.has(r.obj.id));
  const droppedForks = forks.filter((f) => !keepFork(f));
  const droppedRecords = body.filter((r) => !keepSet.has(r.obj.id));

  // compaction 的 firstKeptEntryId 必须仍然可达
  for (const r of keptRecords) {
    const o = r.obj;
    if (o.type === "compaction" && o.firstKeptEntryId && o.firstKeptEntryId !== o.id && !keepSet.has(o.firstKeptEntryId)) {
      console.error(`[abort] ${basename(file)}: compaction ${o.id} 的 firstKeptEntryId=${o.firstKeptEntryId} 位于将被删除的分支, 拒绝改写 (可用 --max-dead 放宽)`);
      return null;
    }
  }

  const report = (tag) => {
    console.log(`${tag} ${basename(file)}`);
    console.log(`  条目: ${body.length} -> ${keptRecords.length}  (删除 ${droppedRecords.length})`);
    console.log(`  体积: ${bytesOf(records)} -> ${bytesOf([...(header ? [header] : []), ...keptRecords])} bytes`);
    console.log(`  叶子: ${leaf.obj.id} (${leaf.obj.type})`);
    const shown = [...droppedForks].sort((a, b) => b.size - a.size);
    if (shown.length === 0) console.log("  无可清理分叉");
    for (const f of shown) {
      console.log(`  - 删除分叉 @${f.parentId} -> ${f.branchRoot.id}: ${f.size} 条 / ${f.bytes}B, 首条 ${preview(f.branchRoot)}`);
    }
    for (const f of forks) {
      if (keepFork(f)) console.log(`  = 保留分叉 @${f.parentId} -> ${f.branchRoot.id}: ${f.size} 条 (超过 --max-dead)`);
    }
  };

  // 组装输出行 (保留原始字节; 只对需要修补的条目重新序列化)
  const outLines = header ? [header.raw] : [];
  const notes = [];
  const existingLabelTargets = new Set();

  for (const r of keptRecords) {
    const o = r.obj;
    if (o.type === "branch_summary" && o.fromId && o.fromId !== "root" && !keepSet.has(o.fromId)) {
      outLines.push(JSON.stringify({ ...o, fromId: o.parentId }));
      notes.push(`branch_summary ${o.id}: fromId ${o.fromId} -> ${o.parentId}`);
      continue;
    }
    if (o.type === "context_edit" && o.targetId && !keepSet.has(o.targetId)) {
      notes.push(`context_edit ${o.id}: 目标 ${o.targetId} 已删除, 丢弃该编辑`);
      continue;
    }
    if (o.type === "label" && o.targetId && !keepSet.has(o.targetId)) {
      notes.push(`label ${o.id}: 目标 ${o.targetId} 已删除, 丢弃该 label`);
      continue;
    }
    if (o.type === "label" && o.label) existingLabelTargets.add(o.targetId);
    outLines.push(r.raw);
  }

  // label 条目在被删分支但目标仍保留: 末尾补回
  const latestLabel = new Map();
  for (const r of body) {
    if (r.obj.type === "label") latestLabel.set(r.obj.targetId, r.obj);
  }
  let tailParent = null;
  for (let i = outLines.length - 1; i >= 0; i--) {
    const id = JSON.parse(outLines[i]).id;
    if (id) {
      tailParent = id;
      break;
    }
  }
  for (const [targetId, o] of latestLabel) {
    if (!o.label || !keepSet.has(targetId)) continue;
    if (existingLabelTargets.has(targetId)) continue;
    if (keepSet.has(o.id)) continue;
    outLines.push(JSON.stringify({ ...o, parentId: tailParent }));
    tailParent = o.id;
    notes.push(`label ${o.id}: 补回 (目标 ${targetId})`);
  }

  // 保证 leaf 是最后一行 (pi 加载时以最后一条作为 leaf)
  // leaf 本身可能因为指向被删条目的 context_edit 被丢弃, 此时退到最近的存活祖先
  const outIds = new Set(outLines.map((l) => JSON.parse(l).id));
  let survivingLeaf = leaf.obj;
  while (survivingLeaf && !outIds.has(survivingLeaf.id)) {
    survivingLeaf = survivingLeaf.parentId ? byId.get(survivingLeaf.parentId)?.obj : null;
  }
  if (!survivingLeaf) {
    console.error(`[abort] ${basename(file)}: 找不到可用的叶子条目, 拒绝改写`);
    return null;
  }
  if (survivingLeaf.id !== leaf.obj.id) {
    notes.push(`leaf ${leaf.obj.id} 已不存在, 改停在 ${survivingLeaf.id} (${survivingLeaf.type})`);
  }
  const lastIdx = outLines.length - 1;
  if (lastIdx > 0) {
    const lastObj = JSON.parse(outLines[lastIdx]);
    if (lastObj.id !== survivingLeaf.id) {
      const leafIdx = outLines.findIndex((l) => JSON.parse(l).id === survivingLeaf.id);
      if (leafIdx >= 0) {
        const [leafLine] = outLines.splice(leafIdx, 1);
        outLines.push(leafLine);
        notes.push(`leaf ${survivingLeaf.id} 移到末行, 保证加载后停在当前分支`);
      }
    }
  }

  const outText = outLines.join("\n") + "\n";

  if (!doWrite) {
    report("[dry-run]");
    for (const n of notes) console.log(`  * 将修补: ${n}`);
    return { file, changed: outText !== raw };
  }
  if (outText === raw) {
    report("[noop]");
    return { file, changed: false };
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backup = `${file}.bak.${stamp}`;
  copyFileSync(file, backup);
  const tmp = `${file}.tmp.${stamp}`;
  writeFileSync(tmp, outText);
  renameSync(tmp, file);

  report("[written]");
  console.log(`  备份: ${backup}`);
  for (const n of notes) console.log(`  * ${n}`);

  // 校验: parentId 链完整 + 末行是 leaf
  const check = readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const checkIds = new Set(check.filter((x) => x.type !== "session").map((x) => x.id));
  const broken = check.filter((x) => x.type !== "session" && x.parentId && !checkIds.has(x.parentId)).length;
  const last = check[check.length - 1];
  console.log(`  校验: parentId 断裂 ${broken} 条, 末行 ${last?.id} (${last?.type})`);
  return { file, changed: true, broken };
}

const results = [];
for (const f of files) {
  const r = processFile(f);
  if (r) results.push(r);
}
if (doWrite) {
  const changed = results.filter((r) => r.changed).length;
  const broken = results.reduce((s, r) => s + (r.broken ?? 0), 0);
  console.log(`\n完成: ${changed}/${results.length} 个会话被裁剪, parentId 断裂合计 ${broken}`);
}
