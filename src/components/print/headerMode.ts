export type HeaderDisplay = 'NAME_ONLY' | 'LOGO_ONLY' | 'BOTH'

export function resolveHeaderMode(
  display: HeaderDisplay | undefined,
  logoUrl?: string | null,
): { showName: boolean; showLogo: boolean } {
  const mode = display || 'NAME_ONLY'
  const showLogo = (mode === 'LOGO_ONLY' || mode === 'BOTH') && !!logoUrl
  const showName = mode === 'NAME_ONLY' || mode === 'BOTH' || !showLogo
  return { showName, showLogo }
}
