/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as adjudicate from '../adjudicate.js'
import type * as audd from '../audd.js'
import type * as catalog from '../catalog.js'
import type * as catalogData from '../catalogData.js'
import type * as cleanupData from '../cleanupData.js'
import type * as connectionData from '../connectionData.js'
import type * as connections from '../connections.js'
import type * as crons from '../crons.js'
import type * as daily from '../daily.js'
import type * as dialData from '../dialData.js'
import type * as dialRunner from '../dialRunner.js'
import type * as dj from '../dj.js'
import type * as djData from '../djData.js'
import type * as firstSync from '../firstSync.js'
import type * as http from '../http.js'
import type * as invitations from '../invitations.js'
import type * as maintenance from '../maintenance.js'
import type * as maintenanceData from '../maintenanceData.js'
import type * as maintenanceRunner from '../maintenanceRunner.js'
import type * as maintenanceSummary from '../maintenanceSummary.js'
import type * as mcp from '../mcp.js'
import type * as mcpTools from '../mcpTools.js'
import type * as musicKit from '../musicKit.js'
import type * as pairData from '../pairData.js'
import type * as pairRunner from '../pairRunner.js'
import type * as pairs from '../pairs.js'
import type * as preferences from '../preferences.js'
import type * as searchBudget from '../searchBudget.js'
import type * as shares from '../shares.js'
import type * as soundcloud from '../soundcloud.js'
import type * as users from '../users.js'
import type * as youtube from '../youtube.js'

import type { ApiFromModules, FilterApi, FunctionReference } from 'convex/server'

declare const fullApi: ApiFromModules<{
  adjudicate: typeof adjudicate
  audd: typeof audd
  catalog: typeof catalog
  catalogData: typeof catalogData
  cleanupData: typeof cleanupData
  connectionData: typeof connectionData
  connections: typeof connections
  crons: typeof crons
  daily: typeof daily
  dialData: typeof dialData
  dialRunner: typeof dialRunner
  dj: typeof dj
  djData: typeof djData
  firstSync: typeof firstSync
  http: typeof http
  invitations: typeof invitations
  maintenance: typeof maintenance
  maintenanceData: typeof maintenanceData
  maintenanceRunner: typeof maintenanceRunner
  maintenanceSummary: typeof maintenanceSummary
  mcp: typeof mcp
  mcpTools: typeof mcpTools
  musicKit: typeof musicKit
  pairData: typeof pairData
  pairRunner: typeof pairRunner
  pairs: typeof pairs
  preferences: typeof preferences
  searchBudget: typeof searchBudget
  shares: typeof shares
  soundcloud: typeof soundcloud
  users: typeof users
  youtube: typeof youtube
}>

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<typeof fullApi, FunctionReference<any, 'public'>>

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<typeof fullApi, FunctionReference<any, 'internal'>>

export declare const components: {
  rateLimiter: import('@convex-dev/rate-limiter/_generated/component.js').ComponentApi<'rateLimiter'>
}
