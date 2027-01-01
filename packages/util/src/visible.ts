/** Writes out characters that would hide, reorder or break off part of a text that somebody else wrote. */
export const visible = (value: string) =>
  value.replace(
    /[\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u2800\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff9-\ufffb\u{e0000}-\u{e0fff}]/gu,
    escaped,
  )

/** The same for an address, where a letter of another alphabet can look like one of ours. */
export const visibleAddress = (value: string) => value.replace(/[^\u0020-\u007e]/gu, escaped)

const escaped = (char: string) => {
  const code = char.codePointAt(0)!.toString(16)
  return code.length > 4 ? `\\u{${code}}` : `\\u${code.padStart(4, "0")}`
}
