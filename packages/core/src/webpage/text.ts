export * as WebText from "./text.js"

import { type DefaultTreeAdapterTypes, parse } from "parse5"

type Node = DefaultTreeAdapterTypes.ChildNode
type Element = DefaultTreeAdapterTypes.Element

export interface Page {
  readonly title?: string
  readonly text: string
  /** The page has scripts but almost no text of its own. */
  readonly needsScript: boolean
}

const hidden = new Set(
  "script style noscript template svg canvas iframe object embed video audio button input select textarea dialog head link meta".split(
    " ",
  ),
)
/** Around the content of a page, on every page of a site. */
const around = new Set(["nav", "footer", "aside"])
const blocks = new Set(
  "address article blockquote body caption dd details div dl dt fieldset figcaption figure form header hgroup html main nav footer aside p section summary table tbody thead tfoot tr ul ol li pre h1 h2 h3 h4 h5 h6 hr".split(
    " ",
  ),
)

const isElement = (node: Node): node is Element => "tagName" in node
const attribute = (node: Element, name: string) => node.attrs.find((item) => item.name === name)?.value

/** The readable text of an HTML page, as Markdown: headings, lists, tables, code and links, without menus and scripts. */
export function fromHtml(html: string, base: string): Page {
  const document = parse(html)
  let title: string | undefined
  let scripts = 0
  const main: Element[] = []
  const visit = (nodes: readonly Node[]) => {
    const waiting = [...nodes].reverse()
    while (waiting.length) {
      const node = waiting.pop()!
      if (!isElement(node)) continue
      if (node.tagName === "script") scripts++
      if (node.tagName === "title" && title === undefined && node.namespaceURI.endsWith("xhtml"))
        title = raw(node.childNodes).replace(/\s+/g, " ").trim()
      if (node.tagName === "main" || attribute(node, "role") === "main") main.push(node)
      for (const child of node.childNodes.toReversed()) waiting.push(child)
    }
  }
  visit(document.childNodes)
  const whole = render(document.childNodes, base, true)
  // The part the page itself calls its main content, unless it holds next to nothing.
  const content = main.length ? render([main[0]], base, false) : ""
  const text = content.length > 200 ? content : whole.length > 0 ? whole : render(document.childNodes, base, false)
  return { ...(title ? { title: title.slice(0, 300) } : {}), text, needsScript: scripts > 0 && text.length < 200 }
}

function render(nodes: readonly Node[], base: string, skipAround: boolean) {
  const text = children(nodes, { base, skipAround, depth: 0, level: 0 })
  return text
    .split(/(```[\s\S]*?\n```)/)
    .map((part, index) => (index % 2 === 1 ? part : part.replace(/[ \t\u00a0]+\n/g, "\n").replace(/\n{3,}/g, "\n\n")))
    .join("")
    .trim()
}

interface Context {
  readonly base: string
  readonly skipAround: boolean
  /** Nested lists, for the indent. */
  readonly depth: number
  /** Nested elements. Below `MAX_LEVEL`, deeper than any real page, only the plain text is kept. */
  readonly level: number
}

const MAX_LEVEL = 400

const children = (nodes: readonly Node[], context: Context): string =>
  context.level > MAX_LEVEL
    ? raw(nodes)
    : nodes.map((node) => one(node, { ...context, level: context.level + 1 })).join("")

/** Inline text on one line, for a heading, a link or a table cell. */
const line = (node: Element, context: Context) => children(node.childNodes, context).replace(/\s+/g, " ").trim()

/** Text that a reader cannot see may be there only for programs like this one. */
const invisible = (node: Element) =>
  attribute(node, "hidden") !== undefined ||
  attribute(node, "aria-hidden") === "true" ||
  /(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(attribute(node, "style") ?? "")

function one(node: Node, context: Context): string {
  if (node.nodeName === "#text") return "value" in node ? node.value.replace(/\s+/g, " ") : ""
  if (!isElement(node)) return ""
  const tag = node.tagName
  if (hidden.has(tag) || (context.skipAround && around.has(tag))) return ""
  if (invisible(node)) return ""
  if (tag === "br") return "\n"
  if (tag === "hr") return "\n\n---\n\n"
  if (/^h[1-6]$/.test(tag)) {
    const text = line(node, context)
    return text ? `\n\n${"#".repeat(Number(tag[1]))} ${text}\n\n` : ""
  }
  if (tag === "pre") {
    const text = raw(node.childNodes).replace(/^\n|\s+$/g, "")
    const language = (attribute(node, "class") ?? firstClass(node)).match(/lang(?:uage)?-([\w+#-]+)/)?.[1] ?? ""
    return text ? `\n\n\`\`\`${language}\n${text.replaceAll("```", "` ` `")}\n\`\`\`\n\n` : ""
  }
  if (tag === "code" || tag === "kbd" || tag === "samp") {
    const text = raw(node.childNodes).replace(/\s+/g, " ")
    return text.trim() ? `\`${text}\`` : ""
  }
  if (tag === "a") {
    const text = line(node, context)
    const target = link(attribute(node, "href"), context.base)
    // The mark beside a heading that links to itself.
    if (attribute(node, "href")?.startsWith("#") && /^[^\p{L}\p{N}]*$/u.test(text)) return ""
    if (!text || !target) return text
    return `[${text}](${target})`
  }
  if (tag === "img") {
    const text = attribute(node, "alt")?.replace(/\s+/g, " ").trim()
    return text ? `[image: ${text}]` : ""
  }
  if (tag === "ul" || tag === "ol") {
    let number = Number(attribute(node, "start") ?? 1) || 1
    const items = node.childNodes.filter(isElement).filter((item) => item.tagName === "li")
    if (items.length === 0) return children(node.childNodes, context)
    const inner = { ...context, depth: context.depth + 1 }
    const text = items
      .map((item) => {
        const content = children(item.childNodes, inner)
          .replace(/\n{2,}/g, "\n")
          .trim()
        const mark = tag === "ol" ? `${number++}. ` : "- "
        return content ? `${mark}${content.replaceAll("\n", `\n${" ".repeat(mark.length)}`)}` : ""
      })
      .filter(Boolean)
      .join("\n")
    return context.depth > 0 ? `\n${text}\n` : `\n\n${text}\n\n`
  }
  if (tag === "table") return table(node, context)
  if (tag === "blockquote")
    return `\n\n${children(node.childNodes, context)
      .trim()
      .split("\n")
      .map((item) => `> ${item}`)
      .join("\n")}\n\n`
  if (blocks.has(tag)) return `\n\n${children(node.childNodes, context)}\n\n`
  return children(node.childNodes, context)
}

function table(node: Element, context: Context) {
  const rows: string[][] = []
  const visit = (element: Element, level: number) => {
    for (const child of element.childNodes.filter(isElement)) {
      if (child.tagName === "tr")
        rows.push(
          child.childNodes
            .filter(isElement)
            .filter((cell) => cell.tagName === "td" || cell.tagName === "th")
            .map((cell) => line(cell, context).replaceAll("|", "\\|")),
        )
      else if (level < 3 && child.tagName !== "caption") visit(child, level + 1)
    }
  }
  visit(node, 0)
  const filled = rows.filter((row) => row.some(Boolean))
  const width = Math.max(0, ...filled.map((row) => row.length))
  // One column is a layout, not a table.
  if (width < 2) return `\n\n${children(node.childNodes, context)}\n\n`
  const text = filled.map((row) => `| ${[...row, ...Array<string>(width - row.length).fill("")].join(" | ")} |`)
  return `\n\n${[text[0], `|${" --- |".repeat(width)}`, ...text.slice(1)].join("\n")}\n\n`
}

function raw(nodes: readonly Node[]): string {
  let text = ""
  const waiting: Node[] = nodes.toReversed()
  while (waiting.length) {
    const next = waiting.pop()!
    if (next.nodeName === "#text" && "value" in next) text += next.value
    if (!isElement(next)) continue
    if (next.tagName === "br") text += "\n"
    if (!["script", "style", "button"].includes(next.tagName) && !invisible(next))
      for (const child of next.childNodes.toReversed()) waiting.push(child)
  }
  return text
}

const firstClass = (node: Element) =>
  node.childNodes
    .filter(isElement)
    .map((child) => attribute(child, "class") ?? "")
    .join(" ")

function link(href: string | undefined, base: string) {
  if (!href || href.startsWith("#")) return undefined
  const url = URL.parse(href.trim(), base)
  if (url?.protocol !== "http:" && url?.protocol !== "https:") return undefined
  return url.href.replaceAll("(", "%28").replaceAll(")", "%29")
}
