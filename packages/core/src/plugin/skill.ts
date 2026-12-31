/// <reference path="../markdown.d.ts" />

export * as SkillPlugin from "./skill.js"

import { define, type Context } from "@rufa-coder/plugin/effect/plugin"
import { Document } from "@rufa-coder/schema/config"
import { Effect } from "effect"
import { AbsolutePath } from "../schema.js"
import { Skill } from "../skill.js"
import { CodeModeApi } from "../codemode/api.js"
import { Config } from "../config.js"
import { Environment } from "../environment/index.js"
import { Flag } from "../flag.js"
import { PermissionPolicy } from "../permission/policy.js"
import { Global } from "@rufa-coder/util/global"
import os from "os"
import content from "./skill/rufa-coder.md" with { type: "text" }
import reportContent from "./skill/report.md" with { type: "text" }
import apiContent from "./skill/rufa-coder-api.md" with { type: "text" }
import { files } from "./skill/rufa-coder/api.js"

export const Content = content
export const ReportContent = reportContent

export const Description =
  "Use this skill for any question about Rufa Coder itself, including how Rufa Coder works, using or configuring it, troubleshooting it, and developing plugins or integrations for it. Also use it for Rufa Coder agents, commands, skills, tools, permissions, MCP servers, providers, models, themes, keybinds, formatters, the CLI and the TUI."
const REPORT_DESCRIPTION =
  "Use when the user wants to report a Rufa Coder issue or bug. Collect standard diagnostics, add user-specific reproduction context, and publish the issue with GitHub CLI."

export const Plugin = define({
  id: "rufa-coder.skill",
  effect: Effect.fn(function* (ctx) {
    const reportContent = yield* reportContentWithDiagnostics(ctx.app)
    const environment = yield* Environment.Service
    const codeModeApi = yield* CodeModeApi.Service
    const config = yield* Config.Service
    const policy = PermissionPolicy.fromRules(
      (yield* config.entries())
        .filter((entry): entry is Document => entry.type === "document")
        .flatMap((entry) => entry.info.permissions ?? []),
    )
    // The API section and its files describe `rufa-coder://` fetch, which only a local server environment provides.
    const api =
      environment.id === Environment.localID &&
      CodeModeApi.isAvailable(codeModeApi) &&
      (yield* Flag.enabled("execute")) &&
      !PermissionPolicy.isActionDenied(policy, "execute") &&
      !PermissionPolicy.isActionDenied(policy, "rufa_coder_api")
    const skills = yield* Skill.Service
    // Skill.Service rather than ctx.skill, whose editor can't add a skill's files.
    yield* skills.transform((editor) => {
      editor.add(
        Skill.Info.make({
          id: Skill.ID.make("rufa-coder"),
          name: Skill.Name.make("Rufa Coder"),
          description: Description,
          path: AbsolutePath.make("skill://rufa-coder/SKILL.md"),
          content: api ? `${Content}\n${apiContent}` : Content,
        }),
        api ? files : undefined,
      )
      editor.add(
        Skill.Info.make({
          id: Skill.ID.make("report"),
          name: Skill.Name.make("Report"),
          description: REPORT_DESCRIPTION,
          path: AbsolutePath.make("skill://report/SKILL.md"),
          content: reportContent,
        }),
      )
    })
  }),
})

const reportContentWithDiagnostics = Effect.fn("SkillPlugin.reportContentWithDiagnostics")(function* (
  app: Context["app"],
) {
  const plugins = yield* configuredPlugins()
  // Under emulation on Windows ARM64, os.arch() reads x64 but PROCESSOR_IDENTIFIER still names the ARM host.
  const emulated =
    process.platform === "win32" && os.arch() === "x64" && process.env.PROCESSOR_IDENTIFIER?.startsWith("ARM")
  return [
    ReportContent,
    "",
    "## Runtime Diagnostics Snapshot",
    "",
    "These values were captured when the built-in report skill was registered. Verify them before publishing.",
    "",
    `- Rufa Coder version: ${app.version}`,
    `- install/channel: ${app.channel}`,
    `- OS: ${os.type()} ${os.release()} (${os.platform()} ${os.arch()}${emulated ? ", emulated on ARM64" : ""})`,
    `- Terminal: ${terminal()}`,
    `- Shell: ${shell()}`,
    `- Active plugins: ${plugins.length === 0 ? "None found in config" : plugins.join(", ")}`,
    `- Log directory: ${Global.Path.log}`,
  ].join("\n")
})

const configuredPlugins = Effect.fn("SkillPlugin.configuredPlugins")(function* () {
  const config = yield* Config.Service
  return (yield* config.entries())
    .filter((entry): entry is Document => entry.type === "document")
    .flatMap((entry) => entry.info.plugins ?? [])
    .map((entry) => (typeof entry === "string" ? entry : entry.package))
    .toSorted()
})

function terminal() {
  return (
    [
      process.env.TERM_PROGRAM ? `TERM_PROGRAM=${process.env.TERM_PROGRAM}` : undefined,
      process.env.TERM ? `TERM=${process.env.TERM}` : undefined,
      process.env.COLORTERM ? `COLORTERM=${process.env.COLORTERM}` : undefined,
    ]
      .filter((item): item is string => item !== undefined)
      .join(", ") || "Unavailable: terminal environment variables are not set"
  )
}

function shell() {
  return (
    process.env.SHELL ??
    process.env.ComSpec ??
    process.env.COMSPEC ??
    "Unavailable: shell environment variable is not set"
  )
}
