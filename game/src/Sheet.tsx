import { useEffect, useRef, type ReactNode } from 'react'

export function Sheet({ label, close, children }: { label: string; close: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => dialog.current?.showModal(), [])
  return (
    <dialog ref={dialog} className="sheet" onClose={close} aria-label={label}>
      {children}
    </dialog>
  )
}
