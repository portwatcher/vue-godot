shader_type spatial;
render_mode unshaded, cull_disabled;

uniform vec3 color : source_color;

void fragment() {
	float radius = length(UV - 0.5) * 2.0;
	if (radius > 1.0 || radius < 0.58 || (radius > 0.8 && radius < 0.84)) {
		discard;
	}
	ALBEDO = color * (radius < 0.7 ? 0.72 : 1.0);
}
