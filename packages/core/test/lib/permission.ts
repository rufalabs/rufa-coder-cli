import { Permission } from "@rufa-coder/core/permission"
import { Effect, Layer } from "effect"

export const permissionLayer = (overrides: Partial<Permission.Interface> = {}) =>
  Layer.mock(Permission.Service, {
    close: Effect.void,
    forSession: () => Effect.succeed([]),
    nested: () => Effect.void,
    assertNotDenied: () => Effect.void,
    // As if a rule allowed everything, so nobody is asked.
    allows: () => Effect.succeed(true),
    ...overrides,
  })

export const permissionService = (overrides: Partial<Permission.Interface> = {}) =>
  Effect.runSync(
    Effect.gen(function* () {
      return yield* Permission.Service
    }).pipe(Effect.provide(permissionLayer(overrides))),
  )
