import notices from "../../../../THIRD_PARTY_NOTICES" with { type: "text" }

// Release builds replace this module with the texts for exactly the packages in the executable (`script/licenses.ts`).
export const thirdParty: string = notices
