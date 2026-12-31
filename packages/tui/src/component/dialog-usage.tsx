import { createMemo, For, onMount, Show } from "solid-js"
import { useAccountUsage } from "../context/account-usage"
import { useTheme } from "../context/theme"
import { DialogHeader, DialogLayout } from "../ui/dialog"
import { currentUsage, resetTime } from "../util/account-usage"

export function DialogUsage() {
  const account = useAccountUsage()
  const theme = useTheme().surface("dialog")
  const windows = createMemo(() => currentUsage(account.usage(), account.now()))
  const filled = (percent: number) => Math.min(20, Math.round(percent / 5))
  const color = (percent: number) =>
    percent >= 90
      ? theme.text.feedback.error.base
      : percent >= 75
        ? theme.text.feedback.warning.base
        : theme.text.feedback.success.base
  onMount(() => void account.refresh())
  return (
    <DialogLayout header={<DialogHeader title="Usage of your Rufa account" />}>
      <Show
        when={windows().length > 0}
        fallback={
          <text fg={theme.text.base} wrapMode="word">
            No usage to show. It is known when you work with your Rufa account: sign in with /connect.
          </text>
        }
      >
        <For each={windows()}>
          {(window) => (
            <box flexDirection="row" gap={1}>
              <text fg={theme.text.base} width={8} flexShrink={0}>
                {window.long}
              </text>
              <text fg={color(window.percent)} flexShrink={0} wrapMode="none">
                {"█".repeat(filled(window.percent))}
                <span style={{ fg: theme.text.muted }}>{"░".repeat(20 - filled(window.percent))}</span>
              </text>
              <text fg={theme.text.base} flexShrink={0} wrapMode="none">
                {`${window.percent} %`}
              </text>
              <Show when={window.resetsAt}>
                {(at) => (
                  <text fg={theme.text.muted} wrapMode="none" truncate>
                    {`resets ${resetTime(at(), account.now())}`}
                  </text>
                )}
              </Show>
            </box>
          )}
        </For>
      </Show>
    </DialogLayout>
  )
}
