extends SceneTree
## Compares each face of a font collection with the same face in a part of that file. Started by `fonts.mjs`.

const SIZE := 64
var ts := TextServerManager.get_primary_interface()


func _initialize() -> void:
	var job: Dictionary = JSON.parse_string(FileAccess.get_file_as_string(OS.get_cmdline_user_args()[0]))
	var out := []
	for file: Dictionary in job.files:
		out.append(compare(file) if file.has("part") else {"names": names(file.path)})
	var answer := FileAccess.open(job.out, FileAccess.WRITE)
	answer.store_string(JSON.stringify(out))
	answer.close()
	quit()


func open_font(data: PackedByteArray, face: int) -> RID:
	var font := ts.create_font()
	ts.font_set_data(font, data)
	ts.font_set_face_index(font, face)
	ts.font_set_hinting(font, TextServer.HINTING_NONE)
	ts.font_set_subpixel_positioning(font, TextServer.SUBPIXEL_POSITIONING_ONE_QUARTER)
	ts.font_set_allow_system_fallback(font, false)
	return font


func names(path: String) -> Array:
	var font := open_font(FileAccess.get_file_as_bytes(path), 0)
	var out := []
	for face in ts.font_get_face_count(font):
		ts.font_set_face_index(font, face)
		out.append(ts.font_get_name(font).to_lower())
	ts.free_rid(font)
	return out


## Everything of a face that does not belong to one letter.
func about(font: RID) -> Dictionary:
	return {
		"name": ts.font_get_name(font), "style": ts.font_get_style_name(font), "weight": ts.font_get_weight(font),
		"stretch": ts.font_get_stretch(font), "looks": ts.font_get_style(font),
		"ascent": ts.font_get_ascent(font, SIZE), "descent": ts.font_get_descent(font, SIZE),
		"underline": [ts.font_get_underline_position(font, SIZE), ts.font_get_underline_thickness(font, SIZE)],
		"axes": ts.font_supported_variation_list(font), "features": ts.font_supported_feature_list(font),
		"names": ts.font_get_ot_name_strings(font), "letters": ts.font_get_supported_chars(font),
	}


## The number, the width and the outline of a letter.
func glyph(font: RID, c: int) -> Array:
	var index := ts.font_get_glyph_index(font, SIZE, c, 0)
	return [index, ts.font_get_glyph_advance(font, SIZE, index), ts.font_get_glyph_contours(font, SIZE, index)]


## Places and numbers of the glyphs of a line, across or down.
func line(font: RID, text: String, orientation: TextServer.Orientation, language: String) -> Array:
	var shaped := ts.create_shaped_text(TextServer.DIRECTION_AUTO, orientation)
	ts.shaped_text_add_string(shaped, text, [font], SIZE, {}, language)
	var out := [ts.shaped_text_get_size(shaped), ts.shaped_text_get_ascent(shaped), ts.shaped_text_get_descent(shaped)]
	for g: Dictionary in ts.shaped_text_get_glyphs(shaped):
		out.append([g.index, g.advance, g.offset])
	ts.free_rid(shaped)
	return out


func compare(file: Dictionary) -> Dictionary:
	var whole := open_font(FileAccess.get_file_as_bytes(file.path), int(file.face))
	var part := open_font(FileAccess.get_file_as_bytes(file.part), int(file.member))
	var different := []
	var mine := about(whole)
	var other := about(part)
	for key: String in mine:
		if mine[key] != other[key]:
			different.append(key)
	var letters: String = mine.letters
	for i in letters.length():
		if glyph(whole, letters.unicode_at(i)) != glyph(part, letters.unicode_at(i)):
			different.append("U+%X" % letters.unicode_at(i))
	# Lines of 64 letters, for what depends on neighbours, the direction and the language.
	var lines := 0
	for at in range(0, letters.length(), 64):
		var text := letters.substr(at, 64)
		for orientation: TextServer.Orientation in [TextServer.ORIENTATION_HORIZONTAL, TextServer.ORIENTATION_VERTICAL]:
			for language: String in ["zh_Hans", "ja"]:
				lines += 1
				if line(whole, text, orientation, language) != line(part, text, orientation, language):
					different.append("line %d %d %s" % [at, orientation, language])
	ts.free_rid(whole)
	ts.free_rid(part)
	return {"letters": letters.length(), "lines": lines, "axes": mine.axes.size(), "features": mine.features.size(), "different": different}
