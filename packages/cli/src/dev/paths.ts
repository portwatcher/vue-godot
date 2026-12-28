import * as path from 'node:path'

/** With `/` between the folders, as Vite and Godot write a path on each system. */
export const slashed = (file: string): string => file.split(path.sep).join('/')
