export const hasAccounts = !!import.meta.env.VITE_CLERK_PUBLISHABLE_KEY
export type Panel = 'sync' | 'scan' | 'share'
export function requestedTool(search: string): Panel | undefined {
  const tool = new URLSearchParams(search).get('tool')
  return tool === 'sync' || tool === 'scan' || tool === 'share' ? tool : undefined
}
export function accountUrl(tool?: Panel, signup = false) {
  const query = new URLSearchParams()
  if (tool) query.set('tool', tool)
  if (signup) query.set('signup', '1')
  return (import.meta.env.VITE_ACCOUNT_ORIGIN || '') + '/account' + (query.size ? '?' + query : '')
}
