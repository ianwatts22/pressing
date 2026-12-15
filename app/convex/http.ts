import { httpRouter } from 'convex/server'
import { httpAction } from './_generated/server'
import { internal } from './_generated/api'
import { handleMcp } from './mcp'

const http = httpRouter()
const handler = httpAction(async (ctx, request) =>
  handleMcp(request, () => ctx.runQuery(internal.daily.status, {})),
)
for (const method of ['POST', 'GET', 'DELETE', 'OPTIONS'] as const) {
  http.route({ path: '/mcp', method, handler })
}
export default http
