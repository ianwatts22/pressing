import { Brand } from './parts'

export function Missing() {
  return (
    <main className="missingPage">
      <Brand />
      <div className="empty">
        <h1>Page not found</h1>
        <p>Check the address, or start again from the home page.</p>
        <a href="/">Back to Pass the Set</a>
      </div>
    </main>
  )
}
