import { cronJobs } from 'convex/server'
import { internal } from './_generated/api'
const crons = cronJobs()
crons.daily('Check dial', { hourUTC: 16, minuteUTC: 0 }, internal.daily.request, { manual: false })
crons.daily('Check linked playlists', { hourUTC: 18, minuteUTC: 10 }, internal.pairs.tick, {})
export default crons
