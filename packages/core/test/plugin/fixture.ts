import { Agent } from "@rufa-coder/core/agent"
import { App } from "@rufa-coder/core/app"
import { Artifact } from "@rufa-coder/core/artifact"
import { BlobStore } from "@rufa-coder/core/blob-store"
import { AISDK } from "@rufa-coder/core/aisdk"
import { Automation } from "@rufa-coder/core/automation"
import { Command } from "@rufa-coder/core/command"
import { Config } from "@rufa-coder/core/config"
import { Credential } from "@rufa-coder/core/credential"
import { Database } from "@rufa-coder/core/database/database"
import { aiHttpClient } from "@rufa-coder/core/effect/app-node-platform"
import { Environment } from "@rufa-coder/core/environment/index"
import { FileAccess } from "@rufa-coder/core/file-access"
import { Flag } from "@rufa-coder/core/flag"
import { LayerNodePlatform } from "@rufa-coder/util/effect/app-node-platform"
import { AppProcess } from "@rufa-coder/util/process"
import { LayerNode } from "@rufa-coder/util/effect/layer-node"
import { Bus } from "@rufa-coder/core/bus"
import { FileSystem } from "@rufa-coder/core/filesystem"
import { FSUtil } from "@rufa-coder/util/fs-util"
import { Global } from "@rufa-coder/util/global"
import { Form } from "@rufa-coder/core/form"
import { Generate } from "@rufa-coder/core/generate"
import { InstructionDiscovery } from "@rufa-coder/core/instruction-discovery"
import { Identity } from "@rufa-coder/core/identity"
import { Integration } from "@rufa-coder/core/integration"
import { Job } from "@rufa-coder/core/job"
import { KV } from "@rufa-coder/core/kv"
import { Location } from "@rufa-coder/core/location"
import { Machines } from "@rufa-coder/core/machine/machines"
import { Mcp } from "@rufa-coder/core/mcp/index"
import { Model } from "@rufa-coder/core/model"
import { ModelsDev } from "@rufa-coder/core/models-dev"
import { Npm } from "@rufa-coder/util/npm"
import { Plugin } from "@rufa-coder/core/plugin"
import { PluginHooks } from "@rufa-coder/core/plugin/hooks"
import { ProviderRefresh } from "@rufa-coder/core/plugin/provider/refresh"
import { Provider } from "@rufa-coder/core/provider"
import { PushList } from "@rufa-coder/core/push/list"
import { PushSender } from "@rufa-coder/core/push/sender"
import { Session } from "@rufa-coder/core/session"
import { SessionInbox } from "@rufa-coder/core/session/inbox"
import { SessionRunnerModel } from "@rufa-coder/core/session/runner/model"
import { SharedCache } from "@rufa-coder/core/shared-cache"
import { InstructionEntry } from "@rufa-coder/core/session/instruction-entry"
import { PersistentPty } from "@rufa-coder/core/persistent-pty"
import { LocationServiceMap } from "@rufa-coder/core/location-service-map"
import { AppNodeBuilder } from "@rufa-coder/core/effect/app-node-builder"
import { Permission } from "@rufa-coder/core/permission"
import { Reference } from "@rufa-coder/core/reference"
import { Rpc } from "@rufa-coder/core/rpc"
import { Skill } from "@rufa-coder/core/skill"
import { SkillDiscovery } from "@rufa-coder/core/skill/discovery"
import { Watcher } from "@rufa-coder/core/filesystem/watcher"
import { Tool } from "@rufa-coder/core/tool"
import { Vcs } from "@rufa-coder/core/vcs"
import { VideoGeneration } from "@rufa-coder/core/video-generation"
import { WebSearch } from "@rufa-coder/core/websearch"
import { Worktree } from "@rufa-coder/core/worktree"
import { WorktreeStrategies } from "@rufa-coder/core/worktree/strategies"
import { Effect, Layer } from "effect"
import { tempLocationLayer } from "../fixture/location"
import { emptyMcpLayer } from "../fixture/mcp"
import { offlineModels } from "../fixture/models"

const npmLayer = Layer.succeed(
  Npm.Service,
  Npm.Service.of({
    add: (name) => Effect.succeed({ directory: "", name }),
    resolve: (name) => Effect.succeed({ directory: "", name }),
    check: () => Effect.succeed(false),
    update: (name) => Effect.succeed({ directory: "", name }),
    follows: () => Effect.succeed(false),
    reject: () => Effect.succeed(false),
    which: () => Effect.undefined,
  }),
)

const generateLayer = Layer.succeed(
  Generate.Service,
  Generate.Service.of({
    text: () => Effect.succeed(""),
    speech: () => Effect.die("unused"),
    image: () => Effect.die("unused"),
    decisions: () => Effect.die("unused"),
    transcription: () => Effect.die("unused"),
    video: {
      start: () => Effect.die("unused"),
      status: () => Effect.die("unused"),
      result: () => Effect.die("unused"),
      cancel: () => Effect.die("unused"),
    },
  }),
)

const configLayer = Config.testLayer()

const permissionLayer = Layer.succeed(
  Permission.Service,
  Permission.Service.of({
    close: Effect.void,
    ask: (input) => Effect.succeed({ id: input.id ?? Permission.ID.create(), effect: "ask" }),
    assert: () => Effect.void,
    assertNotDenied: () => Effect.void,
    allows: () => Effect.succeed(false),
    reply: () => Effect.void,
    get: () => Effect.succeed(undefined),
    forSession: () => Effect.succeed([]),
    list: () => Effect.succeed([]),
    nested: () => Effect.void,
  }),
)

export const makePluginTestLayer = (
  permission = permissionLayer,
  generate = generateLayer,
  replacements: LayerNode.Replacements = [],
) =>
  AppNodeBuilder.build(
    LayerNode.group([
      App.node,
      AppProcess.node,
      FileSystem.node,
      FSUtil.node,
      Location.node,
      Npm.node,
      Credential.node,
      Config.node,
      Flag.node,
      Database.node,
      Environment.node,
      FileAccess.node,
      Global.node,
      Bus.node,
      Form.node,
      Generate.node,
      LayerNodePlatform.httpClient,
      aiHttpClient,
      Plugin.node,
      ProviderRefresh.node,
      Agent.node,
      Artifact.node,
      AISDK.node,
      Automation.node,
      BlobStore.node,
      Provider.node,
      Model.node,
      ModelsDev.node,
      Command.node,
      InstructionDiscovery.node,
      Identity.node,
      Integration.node,
      Job.node,
      KV.node,
      Machines.node,
      Mcp.node,
      SessionInbox.node,
      Session.node,
      SessionRunnerModel.node,
      SharedCache.node,
      InstructionEntry.node,
      PersistentPty.node,
      LocationServiceMap.node,
      Permission.node,
      PluginHooks.node,
      PushList.node,
      PushSender.node,
      Reference.node,
      Rpc.node,
      Skill.node,
      SkillDiscovery.node,
      Tool.node,
      Vcs.node,
      VideoGeneration.node,
      Watcher.node,
      WebSearch.node,
      Worktree.node,
      WorktreeStrategies.node,
    ]),
    [
      Location.node.replace(tempLocationLayer),
      Npm.node.replace(npmLayer),
      Config.node.replace(configLayer),
      Mcp.node.replace(emptyMcpLayer),
      Generate.node.replace(generate),
      Permission.node.replace(permission),
      offlineModels,
      ...replacements,
    ],
  ).pipe(Layer.provideMerge(configLayer))

export const PluginTestLayer = makePluginTestLayer()
