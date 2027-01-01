import fs from "fs/promises"
import { FileMutation } from "@rufa-coder/core/file-mutation"
import { FileSeen } from "@rufa-coder/core/file-seen"
import { AbsolutePath } from "@rufa-coder/core/schema"
import { type ID, localID } from "@rufa-coder/schema/environment"
import type { Session } from "@rufa-coder/schema/session"
import { Effect } from "effect"

/** As if the session had read this file with the read tool. */
export const seen = (sessionID: Session.ID, file: string, content?: { environment: ID; bytes: Uint8Array }) =>
  Effect.promise(async () =>
    FileSeen.note(
      sessionID,
      FileMutation.fileKey({ absolute: AbsolutePath.make(file), environment: { id: content?.environment ?? localID } }),
      FileSeen.stamp(content?.bytes ?? (await fs.readFile(file)), 0),
    ),
  )
