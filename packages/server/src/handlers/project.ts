import { Project } from "@rufa-coder/core/project"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api } from "../api"
import { requestProject } from "../location"
import { ProjectNotFoundError } from "@rufa-coder/protocol/errors"

export const ProjectHandler = HttpApiBuilder.group(Api, "server.project", (handlers) =>
  handlers
    .handle("project.list", (ctx) => Project.Service.use((project) => project.list(ctx.query)))
    .handle("project.update", (ctx) =>
      Effect.gen(function* () {
        const project = yield* Project.Service
        const here =
          ctx.payload.commands?.start === undefined
            ? undefined
            : yield* requestProject(ctx.request, ctx.params.projectID)
        return yield* project.update({ ...ctx.payload, projectID: ctx.params.projectID }, here?.directory)
      }).pipe(
        Effect.mapError(
          () =>
            new ProjectNotFoundError({
              projectID: ctx.params.projectID,
              message: `Project not found: ${ctx.params.projectID}`,
            }),
        ),
      ),
    ),
)
