import { dispatchTime } from './pairData'
import { cronJobs } from 'convex/server'
import { internal } from './_generated/api'
const crons = cronJobs()
crons.daily('Check dial', { hourUTC: 16, minuteUTC: 0 }, internal.daily.request, { manual: false })
crons.daily('Check linked playlists', dispatchTime, internal.pairs.tick, {})
crons.hourly('Check due weekly Apple library scans', { minuteUTC: 37 }, internal.maintenance.tick, {})
export default crons
