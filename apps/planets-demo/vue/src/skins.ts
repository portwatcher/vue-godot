export interface Skin {
  sky: string
  star: string
  card: string
  field: string
  ink: string
  quiet: string
}

export const skins = {
  dark: { sky: '#0b1020', star: '#5a6796', card: '#161d38', field: '#232c50', ink: '#f3f6ff', quiet: '#98a4ce' },
  light: { sky: '#dfe8fb', star: '#a9bbe4', card: '#ffffff', field: '#e8eefc', ink: '#131a33', quiet: '#5c6890' },
} satisfies Record<string, Skin>

/** Text on the color of a planet, in both skins. */
export const ON_ACCENT = '#131a33'
