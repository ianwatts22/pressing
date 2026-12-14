import { httpRouter } from 'convex/server'
import { httpAction } from './_generated/server'
import { handleMcp } from './mcp'

const http = httpRouter()
const handler = httpAction(async (_, request) => handleMcp(request))
for (const method of ['POST', 'GET', 'DELETE', 'OPTIONS'] as const) {
  http.route({ path: '/mcp', method, handler })
}
export default http
