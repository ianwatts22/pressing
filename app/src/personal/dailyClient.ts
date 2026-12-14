export async function dailyCommand(command: string, fields: Record<string, string> = {}) {
  const response = await fetch('/daily', {
    method: 'POST',
    headers: { 'X-Audit': 'local', 'Content-Type': 'application/json' },
    body: JSON.stringify({ command, ...fields }),
  })
  if (!response.ok) throw Error('Private launcher unavailable')
  return (await response.json()).result
}
