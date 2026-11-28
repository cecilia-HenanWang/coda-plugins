# A3.md

# A3 · 修正盲测规约场景 3 的 target 预期

改动依据：A2 实测 6 个 `memory_engine_*` 工具都带 Coda 统一注入的可选 `target`（插件清单 input 里没有、插件去不掉），而 PLAN_5L.md L3 原文是「6 个 `memory_engine_*` 工具，均不必填 `target`」，故把场景 3 第 1 步预期从「都没有 `target` 参数」改为「`target` 不在任何工具的必填参数里，不带 `target` 可路由到本机」，并要求证据列出每个工具的必填参数集合。
