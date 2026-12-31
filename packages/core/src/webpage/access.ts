export * as WebAccess from "./access.js"

import { makeLocationNode } from "@rufa-coder/util/effect/app-node"
import { and, asc, eq, gt, inArray } from "drizzle-orm"
import { Context, Effect, Layer } from "effect"
import { Database } from "../database/database.js"
import type { FileAccess } from "../file-access.js"
import { Permission } from "../permission.js"
import type { SessionErrors } from "../session/error.js"
import { SessionHistory } from "../session/history.js"
import type { SessionMessage } from "../session/message.js"
import { SessionRecentText } from "../session/recent-text.js"
import { SessionSchema } from "../session/schema.js"
import { SessionMessageTable } from "../session/sql.js"
import { SessionStore } from "../session/store.js"
import { WebAddress } from "./address.js"
import { WebDownload } from "./download.js"

/**
 * An address the model writes can carry anything it has read, such as a key, to whoever owns the site. So an address
 * is opened without a question only when it cannot: the user wrote it, or a search or an earlier page showed it, or it
 * is one of the documentation sites below, whose owners would do nothing with it. Any other site asks once.
 */
export interface Request {
  /** Decides whether the URL may be opened, asking the user when needed, and looks its host up. */
  readonly open: (
    url: URL,
    options?: { readonly sends?: boolean; readonly metadata?: Permission.AssertInput["metadata"] },
  ) => Effect.Effect<WebAddress.Resolved, Error | Permission.Error | SessionErrors.NotFoundError>
  /** The same for a redirect, whose address the site chose and not the model. */
  readonly redirect: (
    url: URL,
    from: URL,
    options?: { readonly metadata?: Permission.AssertInput["metadata"] },
  ) => Effect.Effect<WebAddress.Resolved, Error | Permission.Error | SessionErrors.NotFoundError>
}

export interface Interface {
  readonly request: (context: FileAccess.Invocation, permission?: Permission.Interface) => Request
}

export class Service extends Context.Service<Service, Interface>()("@rufa-coder/WebAccess") {}

const documentation = new Set(
  (
    "alpinelinux.org angular.dev astro.build aws.amazon.com bun.sh bun.com cppreference.com crates.io cve.org debian.org deno.com " +
    "developer.android.com developer.apple.com developer.mozilla.org developers.google.com djangoproject.com docker.com " +
    "docs.rs effect.website elixir-lang.org eslint.org expressjs.com fastapi.tiangolo.com flutter.dev getbootstrap.com " +
    "git-scm.com github.com go.dev gradle.org graphql.org hex.pm hexdocs.pm jestjs.io kotlinlang.org kubernetes.io " +
    "laravel.com learn.microsoft.com mariadb.org maven.apache.org mysql.com nextjs.org nginx.org nodejs.org npmjs.com " +
    "numpy.org nuxt.com nvd.nist.gov openjdk.org packagist.org pandas.pydata.org php.net playwright.dev postgresql.org " +
    "prisma.io pypi.org python.org pytorch.org raw.githubusercontent.com react.dev reactnative.dev redis.io " +
    "reactrouter.com ruby-lang.org rubyonrails.org rufalabs.ai rust-lang.org scikit-learn.org sqlite.org " +
    "stackoverflow.com svelte.dev swift.org symfony.com tailwindcss.com typescriptlang.org vite.dev vitest.dev vuejs.org " +
    "w3.org web.dev webpack.js.org whatwg.org wikipedia.org"
  ).split(" "),
)

export const isDocumentation = (host: string) =>
  [...documentation].some((name) => host === name || host.endsWith(`.${name}`))

const plain = (url: URL) => {
  const copy = new URL(url)
  copy.hash = ""
  return copy.href.replace(/^http:/, "https:").replace(/\/$/, "")
}

/**
 * The addresses in a text, in one form, so that `example.com/docs` and `https://example.com/docs/` are the same. `bare` is
 * for the user's own words: there an address may stand without https, and it also allows the start page of its site.
 */
export function addresses(text: string, options: { readonly bare: boolean }) {
  const found = new Set<string>()
  const add = (value: string) => {
    const url = URL.parse(value)
    if (!url || (url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) return
    found.add(plain(url))
    if (options.bare) found.add(plain(new URL("/", url)))
  }
  for (const [match] of text.matchAll(/https?:\/\/[^\s<>"'`\\|]+/gi)) {
    add(match)
    // The end of a sentence or of a Markdown link is not part of the address.
    add(match.replace(/[)\]}.,;:!?*_]+$/, ""))
    add(match.split(/[)\]]/)[0])
  }
  if (options.bare)
    for (const [match] of text.matchAll(/(?<![\w@/.-])(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:\/[^\s<>"'`\\|)\]]*)?/gi))
      add(`https://${match.replace(/[.,;:!?*_]+$/, "")}`)
  return found
}

/** What a message says that the model did not write itself: the user's words, search results and pages. */
function trusted(message: SessionMessage.Info, own: boolean): Set<string> {
  if (message.type === "user") return own ? addresses(message.text, { bare: true }) : new Set()
  if (message.type !== "assistant") return new Set()
  return new Set(
    message.content.flatMap((part) =>
      part.type === "tool" && part.state.status === "completed" && ["webfetch", "websearch"].includes(part.name)
        ? [...addresses(SessionRecentText.serializeToolContent(part.state.content), { bare: false })]
        : [],
    ),
  )
}

const find = (url: URL) =>
  Effect.tryPromise({
    try: () => WebAddress.resolve(url),
    catch: () => new Error(`${url.hostname} was not found. Check the address and the internet connection.`),
  }).pipe(
    // Behind a proxy this computer may not be able to look names up at all.
    Effect.catch((error) =>
      WebDownload.proxied(url) ? Effect.succeed({ addresses: [], local: false }) : Effect.fail(error),
    ),
  )

/**
 * The checks themselves. `seen` says whether an address is known in the session; without it every address outside the
 * documentation sites asks.
 */
export function make(
  context: FileAccess.Invocation,
  permission: Permission.Interface,
  seen: (address: string) => Effect.Effect<boolean, Error | SessionErrors.NotFoundError> = () => Effect.succeed(false),
): Request {
  const approved = new Set<string>()
  const local = Effect.fnUntraced(function* (url: URL, metadata: Permission.AssertInput["metadata"]) {
    if (approved.has(url.origin)) return
    yield* permission.assert({
      action: "local_address",
      resources: [url.origin],
      save: [url.origin],
      metadata: { ...metadata, url: url.href },
      ...Permission.invocation(context),
    })
    approved.add(url.origin)
  })
  return {
    open: Effect.fn("WebAccess.open")(function* (url, options) {
      const metadata = { ...options?.metadata, url: url.href }
      const input = {
        action: "webfetch",
        resources: [url.href],
        save: Permission.site(url.href),
        metadata,
        ...Permission.invocation(context),
      }
      if (WebAddress.isLocal(url)) {
        // One question is enough: the one about this computer or its network.
        yield* permission.assertNotDenied(input)
        yield* local(url, metadata)
        return yield* find(url)
      }
      const known = options?.sends !== true && (isDocumentation(url.hostname) || (yield* seen(plain(url))))
      // Before the name is looked up, because the lookup alone tells the owner of the name what was asked for.
      yield* permission.assert(input, { blanket: known })
      const resolved = yield* find(url)
      if (resolved.local) yield* local(url, metadata)
      return resolved
    }),
    redirect: Effect.fn("WebAccess.redirect")(function* (url, from, options) {
      const metadata = { ...options?.metadata, url: url.href, redirectedFrom: from.href }
      yield* permission.assertNotDenied({
        action: "webfetch",
        resources: [url.href],
        metadata,
        ...Permission.invocation(context),
      })
      const resolved = yield* find(url)
      if (resolved.local) yield* local(url, metadata)
      return resolved
    }),
  }
}

const PAGE = 100

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const permission = yield* Permission.Service
    const sessions = yield* SessionStore.Service
    const db = (yield* Database.Service).db

    const seen = Effect.fn("WebAccess.seen")(function* (id: string, address: string) {
      let current: SessionSchema.ID | undefined = SessionSchema.ID.make(id)
      while (current) {
        const session: SessionSchema.Info | undefined = yield* sessions.get(current)
        if (!session) return false
        let after = -1
        while (true) {
          const rows = yield* db
            .select()
            .from(SessionMessageTable)
            .where(
              and(
                eq(SessionMessageTable.session_id, current),
                gt(SessionMessageTable.seq, after),
                inArray(SessionMessageTable.type, ["user", "assistant"]),
              ),
            )
            .orderBy(asc(SessionMessageTable.seq))
            .limit(PAGE)
            .all()
            .pipe(Effect.orDie)
          // In a sub-agent's session the "user" is the agent that started it.
          for (const message of yield* SessionHistory.decodeMessageRows(db, rows))
            if (trusted(message, session.parentID === undefined).has(address)) return true
          if (rows.length < PAGE) break
          after = rows[rows.length - 1].seq
        }
        current = session.parentID
      }
      return false
    })

    return Service.of({
      request: (context, asked = permission) => make(context, asked, (address) => seen(context.sessionID, address)),
    })
  }),
)

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [Database.node, Permission.node, SessionStore.node],
})
