import { batch, createEffect, createSignal, on, onCleanup } from "solid-js"
import { useToast } from "../ui/toast"
import { currentUsage, usageNotices, type AccountUsage, type Noticed } from "../util/account-usage"
import { useClient } from "./client"
import { useData } from "./data"
import { createSimpleContext } from "./helper"
import { useStorage } from "./storage"

/** The server asks Rufa at most once a minute, so what the last answer used can come a minute later. */
const later = 61_000

/** How much of the Rufa account's limits is used: known from every answer, and asked for when the agent has finished. */
export const { use: useAccountUsage, provider: AccountUsageProvider } = createSimpleContext({
  name: "AccountUsage",
  init: () => {
    const client = useClient()
    const data = useData()
    const toast = useToast()
    const [noticed, updateNoticed] = useStorage().store<Noticed>("usage-notices", { initial: {} })
    const [usage, setUsage] = createSignal<AccountUsage>()
    const [now, setNow] = createSignal(Date.now())
    let again: ReturnType<typeof setTimeout> | undefined
    let reset: ReturnType<typeof setTimeout> | undefined

    const show = (value: AccountUsage | null) => {
      batch(() => {
        setNow(Date.now())
        setUsage(value ?? undefined)
      })
      clearTimeout(reset)
      const next = currentUsage(value ?? undefined, now()).flatMap((window) => window.resetsAt ?? [])
      if (next.length > 0) {
        reset = setTimeout(
          () => void refresh(),
          Math.min(Math.max(1_000, Math.min(...next) - now() + 1_000), 2 ** 31 - 1),
        )
        reset.unref?.()
      }
      const notices = usageNotices(value ?? undefined, noticed, now())
      if (JSON.stringify(notices.noticed) !== JSON.stringify(noticed))
        void updateNoticed((draft) => {
          for (const name of ["fiveHour", "weekly"] as const) delete draft[name]
          Object.assign(draft, notices.noticed)
        }).catch(() => {})
      if (notices.messages.length > 0)
        toast.show({ title: "Usage", message: notices.messages.join("\n"), variant: "warning", duration: 10_000 })
    }
    // A server without this route, or without an answer, leaves the line as it is.
    const refresh = async () => {
      setNow(Date.now())
      await client.api.experimental.usage.account().then(
        (answer) => show(answer.data),
        () => {},
      )
    }
    const finished = () => {
      void refresh()
      clearTimeout(again)
      again = setTimeout(() => void refresh(), later)
      again.unref?.()
    }

    createEffect(
      on(client.connection.status, (status) => {
        if (status === "connected") void refresh()
      }),
    )
    const dispose = [
      data.on("usage.updated", (event) => show(event.data.usage)),
      data.on("credential.updated", () => void refresh()),
      data.on("credential.switched", () => void refresh()),
      data.on("session.execution.succeeded", finished),
      data.on("session.execution.failed", finished),
      data.on("session.execution.interrupted", finished),
    ]
    onCleanup(() => {
      clearTimeout(again)
      clearTimeout(reset)
      dispose.forEach((stop) => stop())
    })

    return { usage, now, refresh }
  },
})
