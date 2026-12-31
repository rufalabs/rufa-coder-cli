import type { Plugin } from "@rufa-coder/plugin/tui"
import { useTerminalDimensions } from "../../../util/terminal-dimensions"
import { onMount } from "solid-js"
import { DialogHighlights } from "../../../component/dialog-highlights"
import type { Story } from "./index"
import { StoryFooter } from "./footer"

// Sample notes, in the form that a release build embeds.
const items = [
  {
    title: "Sample Note One",
    body: "A short note about one change. It is long enough to wrap onto a second line in a narrow terminal, like most real notes.",
  },
  { title: "Sample Note Two", body: "A note that names a command, such as `rufa usage`." },
  { title: "Sample Note Three", body: "A note that names a file, such as `rufa-coder.json`." },
  { title: "Sample Note Four", body: "A note of one line." },
  { title: "Sample Note Five", body: "The last note of the list." },
]

function HighlightsStory(props: { context: Plugin.Context }) {
  const dimensions = useTerminalDimensions()
  const open = (count: number) =>
    props.context.ui.dialog.show(() => <DialogHighlights version="1.0.0" items={items.slice(0, count)} />)

  props.context.keymap.layer(() => ({
    commands: [
      { bind: "o", title: "Open five highlights", group: "Storybook", run: () => open(5) },
      { bind: "t", title: "Open two highlights", group: "Storybook", run: () => open(2) },
      {
        bind: "escape",
        title: "Back to storybook",
        group: "Storybook",
        run: () => props.context.ui.router.navigate({ type: "plugin", name: "storybook" }),
      },
    ],
  }))
  onMount(() => open(5))

  return (
    <box width={dimensions().width} height={dimensions().height} backgroundColor={props.context.theme.background.base}>
      <box flexGrow={1} />
      <StoryFooter
        context={props.context}
        title="storybook / release highlights"
        controls={[
          { shortcut: "o", label: "five highlights" },
          { shortcut: "t", label: "two highlights" },
          { shortcut: "esc", label: "back" },
        ]}
      />
    </box>
  )
}

export const highlightsStory: Story = {
  id: "highlights",
  title: "Release highlights",
  render: (context) => <HighlightsStory context={context} />,
}
