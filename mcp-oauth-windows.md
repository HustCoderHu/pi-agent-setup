# MCP OAuth 登录失败：Windows URL 截断（单一真源）

## 现象

`pi mcp login cloudflare` 在 Windows 上失败：浏览器自动打开授权页后立刻跳回回调并报错，pi 随即退出，来不及手动粘贴链接。

```
invalid_target
The resource parameter must name exactly one configured protected resource
```

任何走系统浏览器、URL 较长的 OAuth 登录都可能复现，不限于 Cloudflare。

## 根因

Windows 的 http/https 默认处理器指向 chrlauncher，而不是 Chrome 本身：

```
HKCU\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\https\UserChoice
  ProgId = chrlauncherURL

HKLM\Software\Classes\chrlauncherURL\shell\open\command
  = "D:\softwares\chrlauncher-win64-stable-codecs-sync\chrlauncher.exe" "%1"
```

chrlauncher 把 URL 截断到 385 个字符。实测（`rundll32 url.dll,FileProtocolHandler` 与 `cmd /c start` 结果相同，因为都走默认处理器）：

| 输入长度 | 实际交给浏览器 |
|---|---|
| 384 / 385 | 原样 |
| 386 / 390 / 400 / 500 / 1000 | 385 |
| 71 | 原样 |

pi 1.7.0 的授权 URL 为 400 字符（本次回调端口 4521），截断到 385 后末尾丢失 15 个字符：

```
...&resource=https%3A%2F%2Fmcp.cloud
```

`resource` 只剩 `https%3A%2F%2Fmcp.cloud`，不是精确的 `https://mcp.cloudflare.com/mcp`。

Cloudflare MCP 的 protected resource 必须精确等于 `https://mcp.cloudflare.com/mcp`。收到不精确的 `resource`（少 `/mcp`，或域名被截断）时，`@cloudflare/workers-oauth-provider` 1.2.2 的 `resolveAuthorizationRequestResource` 直接抛错，就是上面的 `invalid_target`。手动把完整 URL 粘贴到地址栏能成功，因为绕过了 chrlauncher。

pi 自身不是截断者：1.7.0 的 `dist/utils/open-browser.js` 在 Windows 用 `rundll32 url.dll,FileProtocolHandler <url>`，没有 `cmd /c start`，但最终仍会落到系统默认处理器。

## 修复：改用 DCR 短 client_id

Cloudflare MCP 支持 OAuth 动态客户端注册（DCR）。把 MCP 条目改成 `clientRegistration: "dcr"` 后，client_id 从 42 字符的 URL（`https%3A%2F%2Fpi.dev%2Foauth%2Fclient.json`）变成 16 字符的短 ID，授权 URL 从 400 降到 375，落在 385 以内。

项目级 `.pi/mcp.json`：

```json
{
  "mcpServers": {
    "cloudflare": {
      "url": "https://mcp.cloudflare.com/mcp",
      "oauth": {
        "clientRegistration": "dcr"
      },
      "exposure": "codemode"
    }
  }
}
```

等价命令（`-l` 写项目级 `.pi/mcp.json`，不加则写 `~/.pi/agent/mcp.json`）：

```bash
pi mcp add cloudflare \
  --url https://mcp.cloudflare.com/mcp \
  --oauth-client-registration dcr \
  --exposure codemode -l
```

然后正常登录：

```bash
pi mcp login cloudflare -l
```

浏览器会停在同意页，点 Continue -> 选择账号 -> Review permissions -> Authorize 即可，不需要粘贴。

实测（pi 1.7.0，Chrome 141）：URL 375 字符，浏览器收到的 URL 与终端打印完全一致，`resource` 参数完整，同意页标题为 `Authorize pi | Cloudflare`。

如果之前失败留下了坏状态，先 `pi mcp logout cloudflare -l`，再重新登录。

## 排查与备选

- 确认默认处理器：`reg query "HKCU\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\https\UserChoice" /v ProgId`。
- 判断是否被截断：终端打印的 URL 长度与浏览器地址栏不一致，或末尾 `resource` 不完整，就是这个问题。
- 根治所有长链接：把默认 HTTP/HTTPS 处理器改成真正的 Chrome/Edge，或升级 chrlauncher。
- pi 1.7.0 没有 `--no-open`；只有非 TTY 下才会提示手动粘贴，TTY 下会立即自动打开，所以错误回调通常先于用户操作。
- chrlauncher 的行为是上游缺陷，可上报 henrypp/chrlauncher；pi 侧也可把 OAuth `state` 从 64 个 hex 缩到 32，降低对长 URL 的依赖。

## 适用范围

- 本文是 Windows 长 URL 截断问题的单一真源，README 只做索引。
- 适用于任何经系统默认处理器打开、长度超过 385 字符的 OAuth/SSO 链接。
- 测试环境：pi 1.7.0、Chrome 141.0.7390.77、chrlauncher 位于 `D:\softwares\chrlauncher-win64-stable-codecs-sync\chrlauncher.exe`。不同版本或路径的阈值可能不同，用上面的长度对照表复测。
