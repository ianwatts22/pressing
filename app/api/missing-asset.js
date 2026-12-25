// @ts-check
// Files win over rewrites, so only a missing /assets/ file gets here, for example a page from the previous
// deployment asking for its old chunk. The year-long header in vercel.json matches the path whether or not
// the file exists. A function's own Cache-Control overrides it, so browsers never keep the miss.
export default {
  fetch() {
    return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } })
  },
}
