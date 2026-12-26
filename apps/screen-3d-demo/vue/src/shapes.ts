import { type ArrayMesh, Mesh, SurfaceTool, Vector2, Vector3 } from 'godot'

/**
 * A curved picture: a part of a cylinder around the viewer. Any mesh can be a screen when its UV goes
 * from (0, 0) at the top left to (1, 1) at the bottom right.
 */
export function curvedScreen(width: number, height: number, radius: number, columns = 24): ArrayMesh {
  const tool = new SurfaceTool()
  tool.begin(Mesh.PrimitiveType.PRIMITIVE_TRIANGLES)
  const point = (u: number, v: number): void => {
    const angle = ((u - 0.5) * width) / radius
    tool.set_normal(new Vector3(-Math.sin(angle), 0, Math.cos(angle)))
    tool.set_uv(new Vector2(u, v))
    tool.add_vertex(new Vector3(Math.sin(angle) * radius, (0.5 - v) * height, radius - Math.cos(angle) * radius))
  }
  for (let column = 0; column < columns; column++) {
    const [left, right] = [column / columns, (column + 1) / columns]
    for (const [u, v] of [[left, 0], [right, 0], [right, 1], [left, 0], [right, 1], [left, 1]]) point(u, v)
  }
  return tool.commit() as ArrayMesh
}
