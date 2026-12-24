import { requestShare } from './earlyShare'

// Built as its own small file. The studio page loads it from the head for shared links only.
requestShare(location.hash, import.meta.env.VITE_CONVEX_URL)
