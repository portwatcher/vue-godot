export class DOMRect {
  constructor(
    readonly x = 0,
    readonly y = 0,
    readonly width = 0,
    readonly height = 0,
  ) {}
  get left(): number {
    return Math.min(this.x, this.x + this.width)
  }
  get top(): number {
    return Math.min(this.y, this.y + this.height)
  }
  get right(): number {
    return Math.max(this.x, this.x + this.width)
  }
  get bottom(): number {
    return Math.max(this.y, this.y + this.height)
  }
  toJSON(): Record<string, number> {
    const { x, y, width, height, top, right, bottom, left } = this
    return { x, y, width, height, top, right, bottom, left }
  }
}
