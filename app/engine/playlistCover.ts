export function artworkURL(template?: string) {
  if (!template) return
  try {
    const url = new URL(template.replaceAll('{w}', '640').replaceAll('{h}', '640').replaceAll('{f}', 'jpg'))
    if (
      url.protocol !== 'https:' ||
      !url.hostname.endsWith('.mzstatic.com') ||
      url.username ||
      url.password ||
      url.port
    )
      return
    return url.href
  } catch {
    return
  }
}

export async function coverJPEG(template: string, signal: AbortSignal) {
  const url = artworkURL(template)
  if (!url) throw Error('No custom Apple playlist artwork available.')
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    referrerPolicy: 'no-referrer',
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
  })
  if (!response.ok) throw Error('Apple playlist cover unavailable.')
  const blob = await response.blob()
  if (!/^image\/(jpeg|png|webp)$/.test(blob.type) || blob.size > 8_000_000)
    throw Error('Unsupported cover format.')
  const image = await createImageBitmap(blob)
  try {
    const canvas = document.createElement('canvas')
    const size = Math.min(640, image.width, image.height)
    if (!size || image.width !== image.height) throw Error('Use a square playlist cover.')
    canvas.width = canvas.height = size
    const ctx = canvas.getContext('2d')
    if (!ctx) throw Error('Cover conversion unavailable.')
    ctx.drawImage(image, 0, 0, size, size)
    for (const quality of [0.92, 0.82, 0.7, 0.5]) {
      const jpeg = canvas.toDataURL('image/jpeg', quality)
      const data = jpeg.split(',')[1]
      if (jpeg.startsWith('data:image/jpeg;base64,') && data && data.length <= 256000) return data
    }
    throw Error('Cover is too large for Spotify.')
  } finally {
    image.close()
  }
}
