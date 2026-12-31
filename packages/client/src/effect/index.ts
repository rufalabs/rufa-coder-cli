// TODO: Keep additional network capabilities inside Schema and Protocol as the client grows; /effect must never import
// Core or Server. Preserve these datatype exports so internal model reorganizations do not require caller migrations.
import type { Effect } from "effect"
import type { RufaCoder } from "./client.js"

export * from "./generated/index"
export { RufaCoder } from "./client.js"
export type {
  AgentApi,
  AppApi,
  CommandApi,
  ConfigApi,
  EventApi,
  IntegrationApi,
  ModelApi,
  PluginApi,
  ProviderApi,
  ReferenceApi,
  RpcApi,
  RpcClient,
  WebSearchApi,
  SessionApi,
  SkillApi,
} from "./api.js"
export { Agent } from "@rufa-coder/schema/agent"
export { Command } from "@rufa-coder/schema/command"
export { Config } from "@rufa-coder/schema/config"
export { Credential } from "@rufa-coder/schema/credential"
export { Event } from "@rufa-coder/schema/event"
export { EventLog } from "@rufa-coder/schema/event-log"
export { FileSystem } from "@rufa-coder/schema/filesystem"
export { Form } from "@rufa-coder/schema/form"
export { Integration } from "@rufa-coder/schema/integration"
export { Location } from "@rufa-coder/schema/location"
export { Model } from "@rufa-coder/schema/model"
export { Permission } from "@rufa-coder/schema/permission"
export { PermissionSaved } from "@rufa-coder/schema/permission-saved"
export { Project } from "@rufa-coder/schema/project"
export { Worktree } from "@rufa-coder/schema/worktree"
export { Vcs } from "@rufa-coder/schema/vcs"
export { Provider } from "@rufa-coder/schema/provider"
export { Pty } from "@rufa-coder/schema/pty"
export { Question } from "@rufa-coder/schema/question"
export { Reference } from "@rufa-coder/schema/reference"
export { WebSearch } from "@rufa-coder/schema/websearch"
export { AbsolutePath, RelativePath } from "@rufa-coder/schema/schema"
export { Session } from "@rufa-coder/schema/session"
export { SessionInbox } from "@rufa-coder/schema/session-inbox"
export { SessionMessage } from "@rufa-coder/schema/session-message"
export { Skill } from "@rufa-coder/schema/skill"
export { Prompt } from "@rufa-coder/schema/prompt"
export { PromptInput } from "@rufa-coder/schema/prompt-input"
export type { RufaCoderEvent } from "@rufa-coder/protocol/groups/event"
export type RufaCoderClient = Effect.Success<ReturnType<typeof RufaCoder.make>>
