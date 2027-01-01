import { createStore } from "solid-js/store"
import { LongText } from "../../ui/long-text"
import { createMemo, For, Match, onCleanup, Show, Switch } from "solid-js"
import { Portal, useRenderer, type JSX } from "@opentui/solid"
import { Brand } from "@rufa-coder/util/brand"
import { useTerminalDimensions } from "../../util/terminal-dimensions"
import type { TextareaRenderable } from "@opentui/core"
import { useTheme, useThemes } from "../../context/theme"
import type { PermissionReply, PermissionRequest } from "@rufa-coder/client"
import { SplitBorder } from "../../ui/border"
import { useData } from "../../context/data"
import { useRoute } from "../../context/route"
import { filetype } from "../../util/filetype"
import {
  ALSO_WAITING,
  permissionAlwaysLines,
  permissionNotes,
  permissionOptionLabel,
  permissionPresentation,
} from "../../util/permission"
import { createAnswerGuard } from "../../util/answer-guard"
import { getScrollAcceleration } from "../../util/scroll"
import { stringWidth } from "../../util/string-width"
import { useConfig, useCursorStyle } from "../../config"
import { Keymap } from "../../context/keymap"
import { useInteractivity } from "../../context/interactivity"
import { usePathFormatter } from "../../context/path-format"
import { SimulationSemantics } from "../../simulation/semantics"
import { PatchDiff } from "../../component/patch-diff"
import { useToast } from "../../ui/toast"

type PermissionStage = "permission" | "always" | "reject"

function EditBody(props: { file?: string; diff?: string; patch?: string }) {
  const theme = useTheme()
  const themes = useThemes()
  const syntax = themes.currentSyntax
  const config = useConfig().data
  const dimensions = useTerminalDimensions()

  const filepath = createMemo(() => props.file ?? "")
  const diff = createMemo(() => props.diff ?? "")

  const view = createMemo(() => {
    const diffView = config.diffs?.view
    if (diffView === "unified") return "unified"
    if (diffView === "split") return "split"
    return dimensions().width > 120 ? "split" : "unified"
  })

  const ft = createMemo(() => filetype(filepath()))
  const scrollAcceleration = createMemo(() => getScrollAcceleration(config))

  return (
    <box flexDirection="column" gap={1}>
      <Show when={diff()}>
        <scrollbox
          height="100%"
          scrollAcceleration={scrollAcceleration()}
          verticalScrollbarOptions={{
            trackOptions: {
              backgroundColor: theme.background.base,
              foregroundColor: theme.scrollbar.base,
            },
          }}
        >
          <PatchDiff
            diff={diff()}
            hunkFg={theme.diff.text.hunkHeader}
            view={view()}
            filetype={ft()}
            syntaxStyle={syntax()}
            showLineNumbers={true}
            width="100%"
            wrapMode="word"
            fg={theme.text.base}
            addedBg={theme.diff.background.added}
            removedBg={theme.diff.background.removed}
            contextBg={theme.diff.background.context}
            addedSignColor={theme.diff.highlight.added}
            removedSignColor={theme.diff.highlight.removed}
            lineNumberFg={theme.diff.lineNumber.text}
            lineNumberBg={theme.diff.background.context}
            addedLineNumberBg={theme.diff.lineNumber.background.added}
            removedLineNumberBg={theme.diff.lineNumber.background.removed}
          />
        </scrollbox>
      </Show>
      <Show when={!diff()}>
        <Show
          when={props.patch}
          fallback={
            <box paddingLeft={1}>
              <text fg={theme.text.muted}>No diff provided</text>
            </box>
          }
        >
          {(patch) => (
            <scrollbox
              height="100%"
              scrollAcceleration={scrollAcceleration()}
              verticalScrollbarOptions={{
                trackOptions: {
                  backgroundColor: theme.background.base,
                  foregroundColor: theme.scrollbar.base,
                },
              }}
            >
              <code
                filetype="diff"
                // The colours may still have to be downloaded; the user must see what they approve before that.
                drawUnstyledText={true}
                streaming={true}
                syntaxStyle={syntax()}
                content={patch()}
                fg={theme.text.muted}
              />
            </scrollbox>
          )}
        </Show>
      </Show>
    </box>
  )
}

export function PermissionPrompt(props: {
  request: PermissionRequest
  directory?: string
  origin?: string
  width?: number
}) {
  const data = useData()
  const toast = useToast()
  const [store, setStore] = createStore({
    stage: "permission" as PermissionStage,
  })
  const pathFormatter = usePathFormatter()
  const session = createMemo(() => data.session.get(props.request.sessionID))

  const source = createMemo(() => {
    const tool = props.request.source
    if (!tool) return { input: undefined, metadata: undefined }
    const message = data.session.message.get(props.request.sessionID, tool.messageID)
    if (message?.type !== "assistant") return { input: undefined, metadata: undefined }
    const part = message.content.find((part) => part.type === "tool" && part.id === tool.id)
    if (part?.type === "tool" && part.state.status !== "streaming") {
      return { input: part.state.input, metadata: part.state.metadata }
    }
    return { input: undefined, metadata: undefined }
  })

  const theme = useTheme()
  const { navigate } = useRoute()
  const notes = permissionNotes(props.request)
  for (const sessionID of notes.alsoWaiting) void data.session.permission.sync(sessionID).catch(() => undefined)
  // Without those that were answered in the meantime.
  const alsoWaiting = createMemo(() =>
    notes.alsoWaiting.filter((sessionID) => (data.session.permission.list(sessionID)?.length ?? 0) > 0),
  )

  function reply(value: PermissionReply, message?: string) {
    void data.session.permission
      .reply({ sessionID: props.request.sessionID, requestID: props.request.id, decision: value, message })
      .catch((error: unknown) => toast.error(error))
  }

  return (
    <Switch>
      <Match when={store.stage === "reject"}>
        <RejectPrompt
          action={props.request.action}
          instance={props.request.id}
          onConfirm={(message) => {
            reply("reject", message || undefined)
          }}
          onCancel={() => {
            setStore("stage", "permission")
          }}
        />
      </Match>
      <Match when={store.stage === "always"}>
        <SessionQuestion
          id="session.permission.always"
          title="Always allow"
          semanticLabel={`Always allow: ${props.request.action}`}
          instance={props.request.id}
          width={props.width}
          body={(_option, room) => (
            <LongText room={room()} mode="base">
              <AlwaysBody request={props.request} />
            </LongText>
          )}
          options={{ cancel: permissionOptionLabel("cancel"), confirm: permissionOptionLabel("confirm") }}
          escapeKey="cancel"
          fullscreen
          onSelect={(option) => {
            if (option === "confirm") reply("always")
            else setStore("stage", "permission")
          }}
        />
      </Match>
      <Match when={store.stage === "permission"}>
        {(() => {
          const current = permissionPresentation(
            {
              action: props.request.action,
              resources: props.request.resources,
              metadata: props.request.metadata,
              input: source().input,
              toolMetadata: source().metadata,
            },
            pathFormatter.format,
          )
          const diff = () =>
            !current.external &&
            (props.request.action === "edit" ||
              (props.request.action === "protected_edit" && (current.diff || current.patch)))
          const presentationBody = () =>
            diff() ? (
              <EditBody file={current.file} diff={current.diff} patch={current.patch} />
            ) : props.request.action === "external_directory" && !current.external ? (
              <Show when={current.lines.length > 0}>
                <box paddingLeft={1} gap={1}>
                  <text fg={theme.text.muted}>Files and folders</text>
                  <box>
                    <For each={current.lines}>{(line) => <text fg={theme.text.base}>{line}</text>}</For>
                  </box>
                </box>
              </Show>
            ) : (
              <box paddingLeft={1}>
                <For each={current.lines}>
                  {(line) => (
                    <text
                      fg={
                        current.external ||
                        props.request.action === "shell" ||
                        props.request.action === "subagent" ||
                        props.request.action === "task" ||
                        props.request.action === "handoff"
                          ? theme.text.base
                          : theme.text.muted
                      }
                    >
                      {line}
                    </text>
                  )}
                </For>
              </box>
            )

          const header = () => (
            <box flexDirection="column" gap={0}>
              <box flexDirection="row" gap={1} flexShrink={0}>
                <text fg={theme.text.feedback.warning.base} flexShrink={0}>
                  {"△"}
                </text>
                <text fg={theme.text.base} flexShrink={0}>
                  Permission required
                </text>
                <Show when={props.origin}>
                  {(origin) => (
                    <text fg={theme.text.muted} wrapMode="none" truncate flexGrow={1}>
                      {`· from ${origin()}`}
                    </text>
                  )}
                </Show>
              </box>
              <Show when={(current.external || props.request.action !== "shell") && current.title}>
                <box flexDirection="row" gap={1} paddingLeft={2} flexShrink={0}>
                  <text fg={theme.text.muted} flexShrink={0}>
                    {current.icon}
                  </text>
                  <text fg={theme.text.base}>{current.title}</text>
                </box>
              </Show>
              <Show when={notes.notice}>
                <text fg={theme.text.feedback.warning.base} paddingLeft={2}>
                  {notes.notice}
                </text>
              </Show>
              <Show when={alsoWaiting().length > 0}>
                <text fg={theme.text.feedback.warning.base} paddingLeft={2}>
                  {ALSO_WAITING}
                </text>
              </Show>
            </box>
          )

          const body = (
            <SessionQuestion
              title="Permission required"
              semanticLabel={permissionSemanticLabel(props.request.action, current.title)}
              instance={props.request.id}
              width={props.width}
              header={header()}
              body={(option, room) => (
                <Show
                  when={option === "always"}
                  fallback={
                    diff() ? (
                      presentationBody()
                    ) : (
                      <LongText room={room()} mode="base">
                        {presentationBody()}
                      </LongText>
                    )
                  }
                >
                  <LongText room={room()} mode="base">
                    <AlwaysBody request={props.request} />
                  </LongText>
                </Show>
              )}
              // The first one is marked. What allows the most is the farthest from it.
              options={{
                reject: permissionOptionLabel("reject"),
                ...(notes.alsoWaiting.length > 0 ? { other: "Open other session" } : {}),
                once: permissionOptionLabel("once"),
                ...(props.request.save?.length ? { always: permissionOptionLabel("always") } : {}),
              }}
              escapeKey="reject"
              fullscreen
              onSelect={(option) => {
                if (option === "other") {
                  // This question stays open. The other one is answered or rejected where it was asked.
                  const sessionID = alsoWaiting()[0]
                  if (sessionID) navigate({ type: "session", sessionID })
                  else toast.show({ message: "The other session no longer waits for an answer.", variant: "info" })
                  return
                }
                if (option === "always") {
                  setStore("stage", "always")
                  return
                }
                if (option === "reject") {
                  if (session()?.parentID) {
                    setStore("stage", "reject")
                    return
                  }
                  reply("reject")
                  return
                }
                reply("once")
              }}
            />
          )

          return body
        })()}
      </Match>
    </Switch>
  )
}

function AlwaysBody(props: { request: PermissionRequest }) {
  const theme = useTheme()
  return (
    <box paddingLeft={1} gap={1}>
      <For each={permissionAlwaysLines(props.request)}>
        {(line, index) => <text fg={index() === 0 ? theme.text.muted : theme.text.base}>{line}</text>}
      </For>
    </box>
  )
}

export function permissionSemanticLabel(action: string, title?: string) {
  return `Permission required: ${title ?? action}`
}

function RejectPrompt(props: {
  action: string
  instance: string
  onConfirm: (message: string) => void
  onCancel: () => void
}) {
  let input: TextareaRenderable
  const enabled = useInteractivity()
  const theme = useTheme()
  const cursorStyle = useCursorStyle()
  const dimensions = useTerminalDimensions()
  const narrow = createMemo(() => dimensions().width < 80)
  Keymap.createLayer(() => ({
    mode: "base",
    commands: [
      {
        id: "app.exit",
        title: "Cancel permission rejection",
        group: "Permission",
        run(_input, event) {
          if (event?.ctrl && event.name === "c" && input.plainText) {
            input.setText("")
            return
          }
          props.onCancel()
        },
      },
      { bind: "escape", title: "Cancel permission rejection", group: "Permission", run: () => props.onCancel() },
      {
        bind: "return",
        title: "Confirm permission rejection",
        group: "Permission",
        run: () => props.onConfirm(input.plainText),
      },
    ],
  }))

  return (
    <box
      id="session.permission.reject"
      ref={SimulationSemantics.bind(() => ({
        instance: props.instance,
        role: "dialog",
        label: `Reject permission: ${props.action}`,
      }))}
      backgroundColor={theme.background.raised.base}
      border={["left"]}
      borderColor={theme.text.feedback.error.base}
      customBorderChars={SplitBorder.customBorderChars}
    >
      <box gap={1} paddingLeft={1} paddingRight={3} paddingTop={1} paddingBottom={1}>
        <box flexDirection="row" gap={1} paddingLeft={1}>
          <text fg={theme.text.feedback.error.base}>{"△"}</text>
          <text fg={theme.text.base}>Reject permission</text>
        </box>
        <box paddingLeft={1}>
          <text fg={theme.text.muted}>Tell {Brand.title} what to do differently</text>
        </box>
      </box>
      <box
        flexDirection={narrow() ? "column" : "row"}
        flexShrink={0}
        paddingTop={1}
        paddingLeft={2}
        paddingRight={3}
        paddingBottom={1}
        backgroundColor={theme.decrease(theme.background.raised.base)}
        justifyContent={narrow() ? "flex-start" : "space-between"}
        alignItems={narrow() ? "flex-start" : "center"}
        gap={1}
      >
        <textarea
          id="session.permission.reject.message"
          ref={(val: TextareaRenderable) => {
            input = val
            SimulationSemantics.bind(() => ({
              instance: props.instance,
              role: "textbox",
              label: "Rejection reason",
              focused: val.focused,
              disabled: false,
            }))(val)
            val.traits = { status: "REJECT" }
          }}
          focused={enabled()}
          textColor={theme.text.base}
          focusedTextColor={theme.text.base}
          cursorColor={theme.text.base}
          cursorStyle={cursorStyle()}
        />
        <box
          id="session.permission.reject.actions"
          ref={SimulationSemantics.bind(() => ({
            instance: props.instance,
            role: "group",
            label: "Rejection actions",
          }))}
          flexDirection="row"
          gap={2}
          flexShrink={0}
        >
          <box
            id="session.permission.reject.confirm"
            ref={SimulationSemantics.bind(() => ({
              instance: props.instance,
              role: "button",
              label: "Confirm rejection",
              disabled: false,
            }))}
            onMouseUp={() => props.onConfirm(input.plainText)}
          >
            <text fg={theme.text.base}>
              enter <span style={{ fg: theme.text.muted }}>confirm</span>
            </text>
          </box>
          <box
            id="session.permission.reject.cancel"
            ref={SimulationSemantics.bind(() => ({
              instance: props.instance,
              role: "button",
              label: "Cancel rejection",
              disabled: false,
            }))}
            onMouseUp={props.onCancel}
          >
            <text fg={theme.text.base}>
              esc <span style={{ fg: theme.text.muted }}>cancel</span>
            </text>
          </box>
        </box>
      </box>
    </box>
  )
}

export function SessionQuestion<const T extends Record<string, string>>(props: {
  title: string
  semanticLabel?: string
  instance: string
  id?: string
  group?: string
  width?: number
  choicesLabel?: string
  header?: JSX.Element
  /** `room` is the number of rows for the body. */
  body: JSX.Element | ((option: keyof T, room: () => number) => JSX.Element)
  options: T
  escapeKey?: keyof T
  fullscreen?: boolean
  onSelect: (option: keyof T) => void
}) {
  const theme = useTheme()
  const dimensions = useTerminalDimensions()
  const keys = Object.keys(props.options) as (keyof T)[]
  const [store, setStore] = createStore({
    selected: keys[0],
    expanded: false,
  })
  const shortcuts = Keymap.useShortcuts()
  const hint = createMemo(() => (store.expanded ? "minimize" : "fullscreen"))
  const escape = () => (store.expanded ? hint() : props.options[props.escapeKey!]!.toLowerCase())
  const selectHint = keys.length > 1 ? "←/→ or tab" : ""
  const choicesWidth = keys.reduce((total, key) => total + stringWidth(props.options[key]) + 3, -1)
  const hintsWidth = createMemo(
    () =>
      (props.fullscreen ? stringWidth(`${shortcuts.get("permission.prompt.fullscreen")} ${hint()}`) + 2 : 0) +
      stringWidth(
        `${selectHint ? `${selectHint} select, ` : ""}enter confirm${props.escapeKey ? `, esc ${escape()}` : ""}`,
      ),
  )
  // Without the border and the padding.
  const inner = createMemo(() => (store.expanded ? dimensions().width - 4 : (props.width ?? dimensions().width)) - 6)
  const narrow = createMemo(() => choicesWidth + 1 + hintsWidth() > inner())
  // Without the border rows, the header and the row of choices, which takes more rows in a narrow window.
  const room = () =>
    (store.expanded ? dimensions().height - 11 : 8) - (narrow() ? 3 : 0) - (hintsWidth() > inner() ? 1 : 0)
  const guard = createAnswerGuard()
  onCleanup(guard.cancel)
  // It stops at both ends, so that no key leads from the first choice to the last.
  const move = (step: -1 | 1) =>
    guard.move(() => {
      const index = keys.indexOf(store.selected) + step
      setStore("selected", keys[Math.min(Math.max(index, 0), keys.length - 1)])
    })
  const id = () => props.id ?? "session.permission"
  const group = () => props.group ?? "Permission"
  const dismiss = () => {
    guard.cancel()
    if (store.expanded) {
      setStore("expanded", false)
      return
    }
    if (props.escapeKey) props.onSelect(props.escapeKey)
  }

  Keymap.createLayer(() => ({
    mode: "base",
    commands: [
      ...(props.escapeKey
        ? [
            {
              id: "app.exit",
              title: "Reject permission",
              group: group(),
              bind: false as const,
              run: dismiss,
            },
          ]
        : []),
      ...(props.fullscreen
        ? [
            {
              id: "permission.prompt.fullscreen",
              title: "Toggle permission fullscreen",
              group: group(),
              bind: false as const,
              run: () => setStore("expanded", (value) => !value),
            },
          ]
        : []),
      ...(keys.length > 1
        ? [
            // No letters: they may belong to a message that somebody types while the question appears.
            { bind: "left,shift+tab", title: "Previous option", group: group(), run: () => move(-1) },
            { bind: "right,tab", title: "Next option", group: group(), run: () => move(1) },
          ]
        : []),
      {
        bind: "return",
        title: "Select option",
        group: group(),
        run: (_input, event) => {
          const selected = store.selected
          guard.enter(() => props.onSelect(selected), event?.repeated)
        },
      },
      ...(props.escapeKey ? [{ bind: "escape", title: "Reject permission", group: group(), run: dismiss }] : []),
    ],
    bindings: [...(props.escapeKey ? ["app.exit"] : []), ...(props.fullscreen ? ["permission.prompt.fullscreen"] : [])],
  }))

  useRenderer()

  const content = () => (
    <box
      id={id()}
      ref={SimulationSemantics.bind(() => ({
        instance: props.instance,
        role: "dialog",
        label: props.semanticLabel ?? props.title,
        expanded: store.expanded,
      }))}
      backgroundColor={theme.background.raised.base}
      border={["left"]}
      borderColor={theme.background.action.primary.focused}
      customBorderChars={SplitBorder.customBorderChars}
      {...(store.expanded
        ? { top: dimensions().height * -1 + 1, bottom: 1, left: 2, right: 2, position: "absolute" }
        : {
            top: 0,
            maxHeight: 15,
            bottom: 0,
            left: 0,
            right: 0,
            position: "relative",
          })}
    >
      <box gap={1} paddingLeft={1} paddingRight={3} paddingTop={1} paddingBottom={1} flexGrow={1}>
        <Show
          when={props.header}
          fallback={
            <box flexDirection="row" gap={1} paddingLeft={1} flexShrink={0}>
              <text fg={theme.text.feedback.warning.base}>{"△"}</text>
              <text fg={theme.text.base}>{props.title}</text>
            </box>
          }
        >
          <box paddingLeft={1} flexShrink={0}>
            {props.header}
          </box>
        </Show>
        {typeof props.body === "function" ? props.body(store.selected, room) : props.body}
      </box>
      <box
        flexDirection={narrow() ? "column" : "row"}
        flexShrink={0}
        gap={1}
        paddingTop={1}
        paddingLeft={2}
        paddingRight={3}
        paddingBottom={1}
        backgroundColor={theme.decrease(theme.background.raised.base)}
        justifyContent={narrow() ? "flex-start" : "space-between"}
        alignItems={narrow() ? "flex-start" : "center"}
      >
        <box
          id={`${id()}.actions`}
          ref={SimulationSemantics.bind(() => ({
            instance: props.instance,
            role: "listbox",
            label: props.choicesLabel ?? "Permission choices",
          }))}
          flexDirection="row"
          gap={1}
          flexShrink={0}
        >
          <For each={keys}>
            {(option) => (
              <box
                id={`${id()}.action.${String(option)}`}
                ref={SimulationSemantics.bind(() => ({
                  instance: props.instance,
                  role: "option",
                  label: props.options[option],
                  focused: option === store.selected,
                  selected: option === store.selected,
                  disabled: false,
                }))}
                paddingLeft={1}
                paddingRight={1}
                backgroundColor={
                  option === store.selected
                    ? theme.background.action.primary.focused
                    : theme.background.action.primary.base
                }
                onMouseMove={() => setStore("selected", option)}
                onMouseUp={() => {
                  guard.cancel()
                  setStore("selected", option)
                  props.onSelect(option)
                }}
              >
                <text
                  fg={option === store.selected ? theme.text.action.primary.focused : theme.text.action.primary.base}
                >
                  {props.options[option]}
                </text>
              </box>
            )}
          </For>
        </box>
        <box flexDirection="row" flexWrap="wrap" columnGap={2} flexShrink={narrow() ? 1 : 0}>
          <Show when={props.fullscreen}>
            <text fg={theme.text.base} flexShrink={0}>
              {shortcuts.get("permission.prompt.fullscreen")} <span style={{ fg: theme.text.muted }}>{hint()}</span>
            </text>
          </Show>
          <text fg={theme.text.base} wrapMode="word">
            {selectHint}
            <span style={{ fg: theme.text.muted }}>{selectHint ? " select, " : ""}</span>
            enter<span style={{ fg: theme.text.muted }}>{` confirm${props.escapeKey ? ", " : ""}`}</span>
            {props.escapeKey ? "esc" : ""}
            <span style={{ fg: theme.text.muted }}>{props.escapeKey ? ` ${escape()}` : ""}</span>
          </text>
        </box>
      </box>
    </box>
  )

  return (
    <Show when={!store.expanded} fallback={<Portal>{content()}</Portal>}>
      {content()}
    </Show>
  )
}
