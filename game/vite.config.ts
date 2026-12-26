import { Readable } from 'node:stream'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

type Handler = (request: Request) => Promise<Response>

/** Vercel serves api/ when deployed. This does it in development. */
const api: Plugin = {
  name: 'api',
  configureServer(server) {
    server.middlewares.use('/api/room', async (req, res, next) => {
      try {
        const handlers = await server.ssrLoadModule('/api/room.ts')
        const method = req.method ?? 'GET'
        const reply = await (handlers[method] as Handler)(
          new Request(new URL(req.originalUrl!, 'http://localhost'), {
            method,
            headers: { 'x-room-key': String(req.headers['x-room-key'] ?? '') },
            body: method === 'PUT' ? (Readable.toWeb(req) as ReadableStream) : undefined,
            duplex: 'half',
          } as RequestInit),
        )
        res.statusCode = reply.status
        res.setHeader('content-type', 'application/json')
        res.end(await reply.text())
      } catch (error) {
        next(error)
      }
    })
  },
}

export default defineConfig({ plugins: [react(), api] })
