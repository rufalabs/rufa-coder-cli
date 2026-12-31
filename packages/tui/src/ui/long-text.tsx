import { createSignal, Show, type JSX } from "solid-js"
import type { BoxRenderable, ScrollBoxRenderable } from "@opentui/core"
import { Keymap } from "../context/keymap"
import { useTheme } from "../context/theme"

/**
 * What the user is asked to agree to. When it is longer than the room, it scrolls and says so: nobody should answer a
 * question without knowing that a part of it is out of sight.
 */
export function LongText(props: { room: number; mode: string; children: JSX.Element }) {
  const theme = useTheme()
  const [height, setHeight] = createSignal(0)
  let scroll: ScrollBoxRenderable | undefined
  const long = () => height() > props.room
  // One line of the room tells that there is more.
  const lines = () => Math.max(1, long() ? props.room - 1 : props.room)
  // Limited here: a page up at the top would otherwise swallow the next page down.
  const page = (direction: number) =>
    scroll?.scrollTo(
      Math.min(height() - lines(), Math.max(0, Math.max(0, scroll.scrollTop) + direction * Math.max(1, lines() - 1))),
    )
  Keymap.createLayer(() => ({
    mode: props.mode,
    priority: 2,
    enabled: long(),
    commands: [
      { bind: "pageup", title: "Scroll the question", group: "Question", run: () => page(-1) },
      { bind: "pagedown", title: "Scroll the question", group: "Question", run: () => page(1) },
    ],
  }))
  return (
    <box flexShrink={0}>
      <Show when={long()}>
        <text fg={theme.text.feedback.warning.base} wrapMode="none" truncate paddingLeft={1} flexShrink={0}>
          {`▼ ${height()} lines, only ${lines()} fit. Page down shows the rest.`}
        </text>
      </Show>
      <scrollbox
        maxHeight={lines()}
        contentOptions={{ minHeight: 0 }}
        verticalScrollbarOptions={{
          trackOptions: { backgroundColor: theme.background.base, foregroundColor: theme.scrollbar.base },
        }}
        ref={(item: ScrollBoxRenderable) => (scroll = item)}
      >
        <box
          flexShrink={0}
          onSizeChange={function (this: BoxRenderable) {
            setHeight(this.height)
          }}
        >
          {props.children}
        </box>
      </scrollbox>
    </box>
  )
}
