import { cronJobs } from 'convex/server'
import { internal } from './_generated/api'
const crons = cronJobs()
crons.daily('Check dial', { hourUTC: 16, minuteUTC: 0 }, internal.daily.request, { manual: false })
export default crons
