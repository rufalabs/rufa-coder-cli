export * as RufaLicenses from "./licenses"

import license from "../../../../LICENSE" with { type: "text" }
import { thirdParty } from "./third-party"

/** Our licence, then everything the licences of others ask us to ship with a copy of the program. */
export const text = [license, thirdParty].filter(Boolean).join(`\n${"-".repeat(80)}\n\n`)
