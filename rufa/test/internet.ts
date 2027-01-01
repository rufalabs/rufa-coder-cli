/** Stands in for the internet: a proxy that answers every http:// request itself. */
export function internet(pages: Record<string, string>) {
  const seen: string[] = []
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      const { host, pathname, search } = new URL(request.url)
      const address = `${host}${pathname}${search}`
      seen.push(address)
      const page = pages[address]
      if (page?.startsWith("redirect:")) return Response.redirect(page.slice("redirect:".length), 302)
      return new Response(page ?? "nothing here", {
        status: page === undefined ? 404 : 200,
        headers: { "content-type": "text/html" },
      })
    },
  })
  return { url: `http://127.0.0.1:${server.port}`, seen, [Symbol.asyncDispose]: () => server.stop(true) }
}
