# Loads one page in the CSS engine. Modes: "rects" (boxes, optional picture) and "bench".
extends SceneTree

var job: Dictionary


func _initialize() -> void:
	job = JSON.parse_string(FileAccess.get_file_as_string(OS.get_cmdline_user_args()[0]))
	root.size = Vector2i(int(job.viewport[0]), int(job.viewport[1]))
	var answer: Dictionary = await bench() if job.mode == "bench" else await rects()
	var file := FileAccess.open(job.out, FileAccess.WRITE)
	file.store_string(JSON.stringify(answer))
	file.close()
	quit()


func bytes(key: String) -> PackedByteArray:
	return FileAccess.get_file_as_bytes(job[key])


func surface() -> Control:
	var out: Control = ClassDB.instantiate("CssSurface")
	for font: Dictionary in job.fonts:
		out.add_font(font.family, FileAccess.get_file_as_bytes(font.file))
	out.size = root.size
	return out


func open_page() -> Control:
	var page := surface()
	root.add_child(page)
	page.load_table(bytes("ua"), true)
	page.load_table(bytes("table"), false)
	page.set_environment(Vector2(job.viewport[0], job.viewport[1]), false, false, false)
	page.apply(bytes("batch"))
	return page


func rects() -> Dictionary:
	var page := open_page()
	page.update_layout()
	page.paint()
	var out := []
	for id in range(1, int(job.ids) + 1):
		var r: Rect2 = page.get_element_rect(id)
		out.append([r.position.x, r.position.y, r.size.x, r.size.y])
	if job.has("picture"):
		RenderingServer.set_default_clear_color(Color.WHITE)
		for i in 4:
			await process_frame
		root.get_texture().get_image().save_png(job.picture)
	var answer := {"rects": out, "stats": page.take_stats()}
	page.free()
	return answer


func timed(what: Callable) -> float:
	var start := Time.get_ticks_usec()
	what.call()
	return (Time.get_ticks_usec() - start) / 1000.0


func median(values: Array) -> float:
	values.sort()
	return values[values.size() / 2]


## Median render time of a frame while the page moves by `step` pixels a frame.
func frame_time(page: Control, step: float) -> float:
	var viewport := root.get_viewport_rid()
	RenderingServer.viewport_set_measure_render_time(viewport, true)
	var samples := []
	for i in 90:
		page.position.y += step
		await process_frame
		if i >= 10:
			samples.append(RenderingServer.viewport_get_measured_render_time_cpu(viewport) + RenderingServer.viewport_get_measured_render_time_gpu(viewport))
	return median(samples)


func bench() -> Dictionary:
	var ua := bytes("ua")
	var table := bytes("table")
	var batch := bytes("batch")
	var samples := {"load": [], "apply": [], "cascade": [], "layout": [], "paint": []}
	var first := {}
	var memory := {}
	var page: Control
	for round_index in int(job.rounds):
		if page:
			page.free()
		page = surface()
		root.add_child(page)
		var step := {}
		step.load = timed(func() -> void:
			page.load_table(ua, true)
			page.load_table(table, false)
			page.set_environment(Vector2(job.viewport[0], job.viewport[1]), false, false, false))
		var heap: int = page.get_heap_bytes()
		var godot := int(Performance.get_monitor(Performance.MEMORY_STATIC))
		step.apply = timed(func() -> void: page.apply(batch))
		step.cascade = timed(func() -> void: page.restyle())
		step.layout = timed(func() -> void: page.update_layout())
		step.paint = timed(func() -> void: page.paint())
		memory = {"core": page.get_heap_bytes() - heap, "godot": int(Performance.get_monitor(Performance.MEMORY_STATIC)) - godot, "sheet": heap}
		if round_index == 0:
			first = step
		for key: String in step:
			samples[key].append(step[key])
	var mount := {}
	for key: String in samples:
		mount[key] = median(samples[key])
	var mount_stats: Dictionary = page.take_stats()
	var changes := {}
	for change: Dictionary in job.changes:
		var on := FileAccess.get_file_as_bytes(change.on)
		var off := FileAccess.get_file_as_bytes(change.off)
		var parts := {"apply": [], "cascade": [], "layout": [], "paint": [], "total": []}
		var stats := {}
		for i in 41:
			var data := on if i % 2 == 0 else off
			var a := timed(func() -> void: page.apply(data))
			var b := timed(func() -> void: page.restyle())
			var c := timed(func() -> void: page.update_layout())
			var d := timed(func() -> void: page.paint())
			stats = page.take_stats()
			parts.apply.append(a)
			parts.cascade.append(b)
			parts.layout.append(c)
			parts.paint.append(d)
			parts.total.append(a + b + c + d)
		var row := {"stats": stats, "worst": parts.total.max()}
		for key: String in parts:
			row[key] = median(parts[key])
		changes[change.name] = row
	var frames := {"still": await frame_time(page, 0.0), "scroll": await frame_time(page, -7.0)}
	page.free()
	return {"first": first, "mount": mount, "memory": memory, "stats": mount_stats, "changes": changes, "frames": frames}
