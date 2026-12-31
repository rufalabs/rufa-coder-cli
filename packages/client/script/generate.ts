import { NodeFileSystem } from "@effect/platform-node"
import { compile, emitEffectImported, emitEffectShape, emitPromise, write } from "@rufa-coder/httpapi-codegen"
import {
  ClientApi,
  clientNamespace,
  deprecatedClientPaths,
  effectOmitEndpoints,
  groupNames,
  promiseOmitEndpoints,
} from "@rufa-coder/protocol/client"
import { Agent } from "@rufa-coder/schema/agent"
import { Artifact } from "@rufa-coder/schema/artifact"
import { Automation } from "@rufa-coder/schema/automation"
import { BlobStore } from "@rufa-coder/schema/blob-store"
import { Command } from "@rufa-coder/schema/command"
import { Config } from "@rufa-coder/schema/config"
import { Credential } from "@rufa-coder/schema/credential"
import { Event } from "@rufa-coder/schema/event"
import { EventLog } from "@rufa-coder/schema/event-log"
import { FileDiff } from "@rufa-coder/schema/file-diff"
import { FileSystem } from "@rufa-coder/schema/filesystem"
import { Form } from "@rufa-coder/schema/form"
import { Generate } from "@rufa-coder/schema/generate"
import { Instruction } from "@rufa-coder/schema/instruction"
import { InstructionEntry } from "@rufa-coder/schema/instruction-entry"
import { Integration } from "@rufa-coder/schema/integration"
import { Job } from "@rufa-coder/schema/job"
import { Location } from "@rufa-coder/schema/location"
import { Mcp } from "@rufa-coder/schema/mcp"
import { Model } from "@rufa-coder/schema/model"
import { Money } from "@rufa-coder/schema/money"
import { Permission } from "@rufa-coder/schema/permission"
import { PermissionSaved } from "@rufa-coder/schema/permission-saved"
import { Plugin } from "@rufa-coder/schema/plugin"
import { Project } from "@rufa-coder/schema/project"
import { Worktree } from "@rufa-coder/schema/worktree"
import { AgentAttachment, FileAttachment, Prompt, PromptMention } from "@rufa-coder/schema/prompt"
import { PromptInput } from "@rufa-coder/schema/prompt-input"
import { Provider } from "@rufa-coder/schema/provider"
import { Pty } from "@rufa-coder/schema/pty"
import { Push } from "@rufa-coder/schema/push"
import { PtyTicket } from "@rufa-coder/schema/pty-ticket"
import { Question } from "@rufa-coder/schema/question"
import { Reference } from "@rufa-coder/schema/reference"
import { AbsolutePath, RelativePath } from "@rufa-coder/schema/schema"
import { Session } from "@rufa-coder/schema/session"
import { SessionAsset } from "@rufa-coder/schema/session-asset"
import { SessionContextUsage } from "@rufa-coder/schema/session-context-usage"
import { SessionMessage } from "@rufa-coder/schema/session-message"
import { SessionInbox } from "@rufa-coder/schema/session-inbox"
import { Shell } from "@rufa-coder/schema/shell"
import { Skill } from "@rufa-coder/schema/skill"
import { Snapshot } from "@rufa-coder/schema/snapshot"
import { Vcs } from "@rufa-coder/schema/vcs"
import { WebSearch } from "@rufa-coder/schema/websearch"
import { Workspace } from "@rufa-coder/schema/workspace"
import { Effect, Schema } from "effect"
import { fileURLToPath } from "url"

const promiseContract = compile(ClientApi, {
  groupNames,
  omitEndpoints: promiseOmitEndpoints,
  namespace: clientNamespace,
  aliases: deprecatedClientPaths,
})
const effectContract = compile(ClientApi, {
  groupNames,
  omitEndpoints: effectOmitEndpoints,
  namespace: clientNamespace,
  aliases: deprecatedClientPaths,
})
const effectTypeReferences = [
  ...namespaceTypes("Agent", "@rufa-coder/schema/agent", Agent),
  ...namespaceTypes("Artifact", "@rufa-coder/schema/artifact", Artifact),
  ...namespaceTypes("BlobStore", "@rufa-coder/schema/blob-store", BlobStore),
  ...namespaceTypes("Automation", "@rufa-coder/schema/automation", Automation),
  ...namespaceTypes("Command", "@rufa-coder/schema/command", Command),
  ...namespaceTypes("Config", "@rufa-coder/schema/config", Config),
  ...namespaceTypes("Credential", "@rufa-coder/schema/credential", Credential),
  ...namespaceTypes("Event", "@rufa-coder/schema/event", Event),
  ...namespaceTypes("EventLog", "@rufa-coder/schema/event-log", EventLog),
  ...namespaceTypes("FileDiff", "@rufa-coder/schema/file-diff", FileDiff),
  ...namespaceTypes("FileSystem", "@rufa-coder/schema/filesystem", FileSystem),
  ...namespaceTypes("Form", "@rufa-coder/schema/form", Form),
  ...namespaceTypes("Generate", "@rufa-coder/schema/generate", Generate),
  ...namespaceTypes("Instruction", "@rufa-coder/schema/instruction", Instruction),
  ...namespaceTypes("InstructionEntry", "@rufa-coder/schema/instruction-entry", InstructionEntry),
  ...namespaceTypes("Integration", "@rufa-coder/schema/integration", Integration),
  ...namespaceTypes("Job", "@rufa-coder/schema/job", Job),
  typeReference("Location.PublicRef", "@rufa-coder/schema/location", Location.PublicRef),
  typeReference("Location.PublicInfo", "@rufa-coder/schema/location", Location.PublicInfo),
  ...namespaceTypes("Mcp", "@rufa-coder/schema/mcp", Mcp),
  ...namespaceTypes("Model", "@rufa-coder/schema/model", Model),
  ...namespaceTypes("Money", "@rufa-coder/schema/money", Money),
  ...namespaceTypes("Permission", "@rufa-coder/schema/permission", Permission),
  ...namespaceTypes("PermissionSaved", "@rufa-coder/schema/permission-saved", PermissionSaved),
  ...namespaceTypes("Plugin", "@rufa-coder/schema/plugin", Plugin),
  ...namespaceTypes("Project", "@rufa-coder/schema/project", Project),
  ...namespaceTypes("Worktree", "@rufa-coder/schema/worktree", Worktree),
  ...namespaceTypes("PromptInput", "@rufa-coder/schema/prompt-input", PromptInput),
  ...namespaceTypes("Provider", "@rufa-coder/schema/provider", Provider),
  ...namespaceTypes("Pty", "@rufa-coder/schema/pty", Pty),
  ...namespaceTypes("Push", "@rufa-coder/schema/push", Push),
  ...namespaceTypes("PtyTicket", "@rufa-coder/schema/pty-ticket", PtyTicket),
  ...namespaceTypes("Question", "@rufa-coder/schema/question", Question),
  ...namespaceTypes("Reference", "@rufa-coder/schema/reference", Reference),
  ...namespaceTypes("Session", "@rufa-coder/schema/session", Session),
  ...namespaceTypes("SessionAsset", "@rufa-coder/schema/session-asset", SessionAsset),
  ...namespaceTypes("SessionContextUsage", "@rufa-coder/schema/session-context-usage", SessionContextUsage),
  ...namespaceTypes("SessionMessage", "@rufa-coder/schema/session-message", SessionMessage),
  ...namespaceTypes("SessionInbox", "@rufa-coder/schema/session-inbox", SessionInbox),
  ...namespaceTypes("Shell", "@rufa-coder/schema/shell", Shell),
  ...namespaceTypes("Skill", "@rufa-coder/schema/skill", Skill),
  ...namespaceTypes("Snapshot", "@rufa-coder/schema/snapshot", Snapshot),
  ...namespaceTypes("Vcs", "@rufa-coder/schema/vcs", Vcs),
  ...namespaceTypes("WebSearch", "@rufa-coder/schema/websearch", WebSearch),
  ...namespaceTypes("Workspace", "@rufa-coder/schema/workspace", Workspace),
  typeReference("Prompt", "@rufa-coder/schema/prompt", Prompt),
  typeReference("PromptMention", "@rufa-coder/schema/prompt", PromptMention),
  typeReference("FileAttachment", "@rufa-coder/schema/prompt", FileAttachment),
  typeReference("AgentAttachment", "@rufa-coder/schema/prompt", AgentAttachment),
  typeReference("AbsolutePath", "@rufa-coder/schema/schema", AbsolutePath),
  typeReference("RelativePath", "@rufa-coder/schema/schema", RelativePath),
]

await Effect.runPromise(
  Effect.all(
    [
      write(
        emitPromise(promiseContract, {
          mutableOutputs: true,
        }),
        fileURLToPath(new URL("../src/promise/generated", import.meta.url)),
      ),
      write(
        emitEffectImported(effectContract, {
          module: "../../contract",
          api: "ClientApi",
          shapeModule: "../api/api.js",
        }),
        fileURLToPath(new URL("../src/effect/generated", import.meta.url)),
      ),
      write(
        emitEffectShape(effectContract, {
          typeReferences: effectTypeReferences,
          outputTypes: {
            "event.subscribe": {
              name: "RufaCoderEvent",
              import: 'import type { RufaCoderEvent } from "@rufa-coder/protocol/groups/event"',
            },
          },
        }),
        fileURLToPath(new URL("../src/effect/api", import.meta.url)),
      ),
    ],
    { concurrency: 3, discard: true },
  ).pipe(Effect.provide(NodeFileSystem.layer)),
)

function namespaceTypes(namespace: string, module: string, values: object) {
  return Object.entries(values).flatMap(([name, schema]) =>
    Schema.isSchema(schema) ? [typeReference(`${namespace}.${name}`, module, schema)] : [],
  )
}

function typeReference(name: string, module: string, schema: Schema.Top) {
  return {
    schema,
    name,
    import: `import type { ${name.split(".")[0]} } from ${JSON.stringify(module)}`,
  }
}
