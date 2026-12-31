import { createMemo, Show } from "solid-js"
import { useAccountUsage } from "../context/account-usage"
import { useTheme } from "../context/theme"
import { currentUsage, usageLine } from "../util/account-usage"

/** One small line; nothing at all while the usage is not known. */
export function AccountUsageLine(props: { width: number }) {
  const account = useAccountUsage()
  const theme = useTheme()
  const text = createMemo(() => usageLine(account.usage(), account.now(), props.width))
  const color = createMemo(() => {
    const most = Math.max(0, ...currentUsage(account.usage(), account.now()).map((window) => window.percent))
    if (most >= 90) return theme.text.feedback.error.base
    if (most >= 75) return theme.text.feedback.warning.base
    return theme.text.muted
  })
  return (
    <Show when={text()}>
      <text fg={color()} wrapMode="none" flexShrink={0} selectable={false}>
        {text()}
      </text>
    </Show>
  )
}
