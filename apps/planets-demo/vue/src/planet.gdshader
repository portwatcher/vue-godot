shader_type spatial;
render_mode unshaded;

// Flat colors in steps, as in a picture book.
uniform vec3 color_a : source_color;
uniform vec3 color_b : source_color;
uniform vec3 color_c : source_color;
uniform vec3 color_d : source_color;
uniform float stripes = 0.0;
uniform float detail = 2.0;
uniform float seed = 0.0;
uniform float turn = 0.25;

varying vec3 surface;

float hash(vec3 cell) {
	cell = fract(cell * vec3(0.1031, 0.1030, 0.0973) + seed * 0.013);
	cell += dot(cell, cell.yxz + 33.33);
	return fract((cell.x + cell.y) * cell.z);
}

float noise(vec3 at) {
	vec3 cell = floor(at);
	vec3 inside = smoothstep(0.0, 1.0, fract(at));
	vec4 low = vec4(hash(cell), hash(cell + vec3(1, 0, 0)), hash(cell + vec3(0, 1, 0)), hash(cell + vec3(1, 1, 0)));
	vec4 high = vec4(hash(cell + vec3(0, 0, 1)), hash(cell + vec3(1, 0, 1)), hash(cell + vec3(0, 1, 1)), hash(cell + vec3(1, 1, 1)));
	vec4 deep = mix(low, high, inside.z);
	vec2 flat_part = mix(deep.xz, deep.yw, inside.x);
	return mix(flat_part.x, flat_part.y, inside.y);
}

void vertex() {
	float angle = TIME * turn;
	surface = mat3(vec3(cos(angle), 0, sin(angle)), vec3(0, 1, 0), vec3(-sin(angle), 0, cos(angle))) * normalize(VERTEX);
}

void fragment() {
	vec3 at = normalize(surface);
	float land = noise(at * detail + 7.0) * 0.68 + noise(at * detail * 2.3 + 3.0) * 0.32;
	float band = sin(at.y * 5.2 * detail + (land - 0.5) * 2.4) * 0.5 + 0.5;
	float height = mix(land, band, stripes);

	vec3 color = color_a;
	color = mix(color, color_b, step(0.36, height));
	color = mix(color, color_c, step(0.54, height));
	color = mix(color, color_d, step(0.74, height));

	// The sun shines from the upper left of the camera, on every planet in the same way.
	float light = dot(normalize(NORMAL), normalize(vec3(-0.55, 0.5, 0.67)));
	color *= light > 0.42 ? 1.0 : (light > 0.02 ? 0.78 : 0.5);
	ALBEDO = color;
}
