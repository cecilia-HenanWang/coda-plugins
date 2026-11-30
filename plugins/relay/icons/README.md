# relay 的 Agent 图标

`relay.svg`：自绘的单色图形，上下两支方向相反的箭头（两台之间往返），与插件自己的符号 `arrow.left.arrow.right` 同义。清单里按单色（`template: true`）声明，随文字颜色着色。

SVG 是可审阅的源文件，PDF 是由 CairoSVG 转换的等比矢量资源，清单的 `icon` 指向 PDF。重新生成 PDF（开发工具，不是构建或运行依赖；macOS 上用 Homebrew 的 cairo 时要加 `DYLD_FALLBACK_LIBRARY_PATH=/opt/homebrew/lib`）：

```sh
uv run --with cairosvg python - <<'PY'
import cairosvg
cairosvg.svg2pdf(url='relay.svg', write_to='relay.pdf')
PY
```
