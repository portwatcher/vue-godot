import { Shader, ShaderMaterial, type Texture2D } from 'godot'

export interface ScreenMaterialOptions {
  transparent: boolean
  lit: boolean
  doubleSided: boolean
}

/**
 * The texture of a viewport has no smaller copies (mipmaps), so a far screen
 * would flicker. This takes as many samples as a pixel covers instead: one for
 * a near screen, at most 16 in each direction. Each row and column begins a
 * little later than the one before, or fine stripes would meet all the samples
 * in the same place.
 */
function screenShader({ transparent, lit, doubleSided }: ScreenMaterialOptions): string {
  const modes = [
    ...(lit ? [] : ['unshaded', 'shadows_disabled']),
    'fog_disabled',
    transparent ? 'blend_premul_alpha' : 'blend_mix',
    doubleSided ? 'cull_disabled' : 'cull_back',
  ]
  // A transparent viewport has its colors multiplied by the alpha, and that
  // before the conversion to linear light, so `source_color` would be wrong.
  const take = transparent
    ? `vec4 take(vec2 at) {
	vec4 color = textureLod(screen, at, 0.0);
	if (color.a <= 0.0) return vec4(0.0);
	vec3 plain = min(color.rgb / color.a, vec3(1.0));
	plain = mix(pow((plain + 0.055) / 1.055, vec3(2.4)), plain / 12.92, lessThan(plain, vec3(0.04045)));
	return vec4(plain * color.a, color.a);
}`
    : `vec4 take(vec2 at) {
	return textureLod(screen, at, 0.0);
}`
  return `shader_type spatial;
render_mode ${modes.join(', ')};

uniform sampler2D screen : ${transparent ? '' : 'source_color, '}filter_linear, repeat_disable;

${take}

void fragment() {
	vec2 size = vec2(textureSize(screen, 0));
	vec2 dx = dFdx(UV);
	vec2 dy = dFdy(UV);
	vec2 count = clamp(ceil(vec2(length(dx * size), length(dy * size)) * 0.75), vec2(1.0), vec2(16.0));
	vec4 sum = vec4(0.0);
	for (float y = 0.5; y < count.y; y += 1.0) {
		for (float x = 0.5; x < count.x; x += 1.0) {
			vec2 at = (vec2(x, y) + vec2(y, x) / count.yx - 0.5) / count - 0.5;
			sum += take(UV + dx * at.x + dy * at.y);
		}
	}
	sum /= count.x * count.y;
	ALBEDO = sum.rgb;
${transparent ? '\tALPHA = sum.a;\n' : ''}}
`
}

const shaders = new Map<string, Shader>()

export function createScreenMaterial(
  texture: Texture2D,
  options: ScreenMaterialOptions,
): ShaderMaterial {
  const code = screenShader(options)
  let shader = shaders.get(code)
  if (!shader) {
    shader = new Shader()
    shader.code = code
    shaders.set(code, shader)
  }
  const material = new ShaderMaterial()
  material.shader = shader
  material.set_shader_parameter('screen', texture)
  return material
}
