/**
 * Is the payload on screen a SUBSET of the history — one no total may be computed from?
 *
 * The first answer the app paints is `/api/data?partial=1&slim=1` (`partialReason: 'slim'`): the stats
 * cache plus only the NEWEST sessions, with their per-day split dropped. On a cold server it is the
 * `quick` subset instead (no transcript walk, no git). Both are honest prefixes of the truth, and both
 * are the wrong input for a sum: the Overview's commits, files, streak and every per-session total
 * came out as real-looking numbers over a few hundred sessions, then changed a second later when the
 * full payload landed — reported as "some values show something else and only load later".
 *
 * `snapshot` is NOT a subset: it is the previous run's FULL build, the correct value as of then.
 */
export function isSubsetPayload(data: { partial?: boolean; partialReason?: string } | null | undefined): boolean {
  if (!data?.partial) return false
  return data.partialReason === 'slim' || data.partialReason === 'quick'
}
