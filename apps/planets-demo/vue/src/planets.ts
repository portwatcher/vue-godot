/** What the app knows about one planet. */
export interface Planet {
  name: string
  about: string
  /** Gravity at the surface or at the cloud tops, in m/s². */
  gravity: number
  day: string
  year: string
  /** The color of the planet in the interface. */
  accent: string
  look: {
    /** From the lowest to the highest part of the pattern. */
    colors: [string, string, string, string]
    /** 0: continents. 1: stripes along the equator. */
    stripes: number
    detail: number
    size: number
    ring?: string
  }
}

export const planets: Planet[] = [
  {
    name: 'Earth',
    about: 'Oceans, clouds and you',
    gravity: 9.8,
    day: '24 h',
    year: '365 d',
    accent: '#5cc8ff',
    look: { colors: ['#1f6fd6', '#2f8df0', '#4fc27a', '#f4fbff'], stripes: 0, detail: 1.7, size: 1 },
  },
  {
    name: 'Mars',
    about: 'The red one next door',
    gravity: 3.7,
    day: '24.6 h',
    year: '687 d',
    accent: '#ff8a5c',
    look: { colors: ['#a8432a', '#cf5b36', '#e67c4e', '#f6b48a'], stripes: 0.15, detail: 2.3, size: 0.86 },
  },
  {
    name: 'Jupiter',
    about: 'A storm older than all of us',
    gravity: 24.8,
    day: '9.9 h',
    year: '11.9 y',
    accent: '#ffc58a',
    look: { colors: ['#b5714a', '#dba877', '#f3d9b5', '#fbf0de'], stripes: 1, detail: 2.6, size: 1.16 },
  },
  {
    name: 'Saturn',
    about: 'Mostly here for the rings',
    gravity: 10.4,
    day: '10.7 h',
    year: '29.4 y',
    accent: '#f5d78e',
    look: { colors: ['#c9995a', '#e2bb78', '#f0d59c', '#f8e8c4'], stripes: 1, detail: 1.7, size: 0.88, ring: '#e9cf9c' },
  },
  {
    name: 'Neptune',
    about: 'Fast winds, long winters',
    gravity: 11.2,
    day: '16.1 h',
    year: '165 y',
    accent: '#8aa2ff',
    look: { colors: ['#2b46c9', '#3f63e6', '#5f86f7', '#a9c2ff'], stripes: 0.8, detail: 1.5, size: 0.96 },
  },
]

const EARTH_GRAVITY = 9.8

/** What scales on the planet show for somebody with this weight on Earth. */
export const weightOn = (planet: Planet, weight: number): number => Math.round((weight * planet.gravity) / EARTH_GRAVITY)
