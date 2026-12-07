/**
 * packCovers.ts — the real covers of the skill packs, EMBEDDED in the app (Vite hashes them into `/assets`, so
 * they work offline and need nothing outside `'self'`). Already cropped for the card: never re-crop them.
 * A pack not listed here keeps the CSS art. The phone's crop positions live in `agentiskills.css`.
 */
import character3d from './covers/character-3d-picker-cover.webp'
import siteBuilder from './covers/site-builder-picker-cover.webp'
import siteBuilderMobile from './covers/site-builder-picker-cover-mobile.webp'
import videoLocal from './covers/video-local-picker-cover.mp4'
import videoLocalPoster from './covers/video-local-picker-cover.webp'

export interface PackCover {
  /** The still picture: the cover itself, or the video's poster. */
  image: string
  /** A narrower file for the phone's card. */
  mobile?: string
  /** A muted loop played over the poster (never under reduced motion). */
  video?: string
}

const COVERS: Record<string, PackCover> = {
  'site-builder': { image: siteBuilder, mobile: siteBuilderMobile },
  'video-local': { image: videoLocalPoster, video: videoLocal },
  'character-3d': { image: character3d },
}

export const packCover = (id: string): PackCover | undefined => (Object.hasOwn(COVERS, id) ? COVERS[id] : undefined)
