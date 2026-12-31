import { Plugin } from "@rufa-coder/plugin/tui"
import { createMermaidCodeBlockRenderer } from "./markdown.js"
import { resolveRufaCoderDiagramPalette } from "./palette.js"

export default Plugin.define({
  id: "rufa-coder.merman",
  setup(context) {
    context.markdown.registerCodeBlockRenderer(
      "mermaid",
      createMermaidCodeBlockRenderer(context.renderer, () => ({
        colors: resolveRufaCoderDiagramPalette(context.theme, context.themeMode),
      })),
    )
  },
})
