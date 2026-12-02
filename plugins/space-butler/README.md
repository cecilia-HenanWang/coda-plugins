# 空间管家

悬浮在屏幕上的管家：在本机带 `space-butler` 与 `coda-admin` 标签的空目录里发起管家会话，显示本机待签的控制面操作与近期管家会话。

- `main.mjs`：同步设置、定位管家目录、统计待签数、汇总近期管家会话。
- 申请的权限：`coda/project@1` 读、`coda/thread@1` 读、`coda/control@1` 读与调用（不含 `admin`）。
