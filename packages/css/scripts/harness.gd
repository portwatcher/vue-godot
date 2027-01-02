# Loads one page in the CSS engine. Modes: "rects" (boxes, optional picture), "late", "fonts", "bench", "reuse", "visits", "texts", "blur" and "input".
# An exported app has the job inside and prints the answer to the log.
class_name CssHarness
extends SceneTree

var job: Dictionary
## Folder of the job's files, or empty when the paths are absolute.
var base := ""
## The control of the "control" step, and how often it was pressed.
var control: Control
var presses := 0
## The picture of the "late" step, and how often the listener of the "close" step ran.
var late: Texture2D
var closed := 0
## What a step `busy` saw.
var busy := {}
## What the "boxes" step read.
var boxes := []
## What the "place" step read.
var places := []
## Whether the page took the last key.
var handled := false
## The first page with `warm`, which knows its fonts already.
var warm: Control


func _initialize() -> void:
	var args := OS.get_cmdline_user_args()
	if args.is_empty():
		await installed()
		quit()
		return
	job = JSON.parse_string(FileAccess.get_file_as_string(args[0]))
	root.size = Vector2i(int(job.viewport[0]), int(job.viewport[1]))
	var answer: Dictionary
	match job.mode:
		"fonts": answer = used_fonts()
		"bench": answer = await bench()
		"input": answer = await input()
		"reuse": answer = await reuse()
		"visits": answer = await visits()
		"late": answer = await long_page()
		"texts": answer = await texts()
		"blur": answer = await blur()
		_: answer = await rects()
	var file := FileAccess.open(job.out, FileAccess.WRITE)
	file.store_string(JSON.stringify(answer))
	file.close()
	quit()


## The app of `bench-android.mjs`. It reads its options from a file, so a new measurement needs no new package:
## `pages` (all by default), `dir` (pages outside the package), `rounds`, `run` (comes back in the results), and `show`
## (seconds; shows the first page and measures nothing), and `warm` (languages for `warm_fonts`, a second before the first page).
## `input` (`steps` and more of a job for `input()`) performs steps on the first page instead of a measurement.
func installed() -> void:
	if OS.has_feature("web"):
		await in_browser()
		return
	var config: Dictionary = JSON.parse_string(FileAccess.get_file_as_string("res://bench/app.json"))
	var options := {}
	if FileAccess.file_exists(config.options):
		var read: Variant = JSON.parse_string(FileAccess.get_file_as_string(config.options))
		if read is Dictionary:
			options = read
	var folder: String = options.get("dir", "res://bench")
	var ready := await settled()
	var device := {"settled": ready, "window": str(DisplayServer.window_get_size()), "gpu": RenderingServer.get_video_adapter_name(), "debug": OS.is_debug_build(), "cpu": OS.get_processor_name()}
	for name: String in options.get("pages", config.pages):
		base = "%s/%s/" % [folder, name]
		if not FileAccess.file_exists(base + "job.json"):
			print("[css-bench] ", JSON.stringify({"about": {"page": name, "run": options.get("run", ""), "device": {}, "elements": 0}}))
			continue
		job = JSON.parse_string(FileAccess.get_file_as_string(base + "job.json"))
		job.rounds = options.get("rounds", job.rounds)
		device.ratio = ratio()
		var about := {"page": name, "run": options.get("run", ""), "device": device, "elements": job.elements}
		if options.get("warm", ""):
			warm = surface()
			var call := timed(func() -> void: warm.warm_fonts(options.warm))
			await create_timer(1.0).timeout
			device.warm = "%s: %.1f ms" % [options.warm, call]
		if options.has("input"):
			job.merge(options.input, true)
			for step: Dictionary in (await input()).steps:
				print("[css-bench] ", JSON.stringify({"step": {"aside": step.aside, "focused": step.focused}}))
			break
		if options.has("show"):
			root.add_child(ColorRect.new())
			root.get_child(-1).size = root.get_visible_rect().size
			var page := open_page(root)
			page.paint()
			await create_timer(options.show).timeout
			break
		var answer := await blur() if job.mode == "blur" else await bench()
		# A log line has a limit, so each part is a line.
		for key: String in answer:
			print("[css-bench] ", JSON.stringify({key: answer[key]}))
		print("[css-bench] ", JSON.stringify({"about": about}))
	print("[css-bench] end")


## The page of `web.mjs`: one job of the mode "rects". `window.cssAnswer` gets the answer, with the picture in it.
func in_browser() -> void:
	base = "res://web/"
	job = JSON.parse_string(FileAccess.get_file_as_string(base + "job.json"))
	var answer := await rects()
	if job.has("picture"):
		answer.picture = Marshalls.raw_to_base64(FileAccess.get_file_as_bytes(job.picture))
	JavaScriptBridge.eval("window.cssAnswer = %s" % JSON.stringify(answer), true)


## Waits until the window has the size of the screen and the page is stretched to it. A phone sends the size some frames
## after the start, and a mount before that would draw its text for a wrong pixel ratio.
func settled() -> bool:
	var page := Vector2(root.content_scale_size)
	var steady := 0
	for i in 300:
		await process_frame
		var window := Vector2(DisplayServer.window_get_size())
		var scale := minf(window.x / page.x, window.y / page.y)
		var done := window.y > window.x and absf(root.get_visible_rect().size.x * scale - window.x) < 2.0
		steady = steady + 1 if done else 0
		if steady == 20:
			return true
	return false


## A file of the job. Paths of an installed page are relative to its folder.
func read_file(path: String) -> PackedByteArray:
	return FileAccess.get_file_as_bytes(base + path)


func bytes(key: String) -> PackedByteArray:
	return read_file(job[key])


## Numbers and texts of a batch file.
func unpack(data: PackedByteArray) -> Array:
	var end := 4 + data.decode_u32(0)
	return [data.slice(4, end), data.slice(end).get_string_from_utf8()]


func apply(page: Control, batch: Array) -> void:
	page.apply(batch[0], batch[1])


func surface() -> Control:
	var out: Control = ClassDB.instantiate("CssSurface")
	for font: Dictionary in job.fonts:
		if font.has("range"):
			out.add_font_file(font.family, base + font.file, font.range)
		else:
			out.add_font(font.family, read_file(font.file))
	out.size = Vector2(job.viewport[0], job.viewport[1])
	return out


## Physical pixels for each CSS pixel.
func ratio() -> float:
	# An installed app stretches the page over the screen.
	return job.ratio if job.has("ratio") else float(DisplayServer.window_get_size().x) / root.get_visible_rect().size.x


## The surface that `warm` prepared, once, and then new ones.
func first_surface() -> Control:
	var out := warm if warm else surface()
	warm = null
	return out


func open_page(parent: Node = root) -> Control:
	var page := first_surface()
	parent.add_child(page)
	page.load_table(bytes("ua"), true)
	page.load_table(bytes("table"), false)
	# A screen that the page has before the one of the job.
	var first: Dictionary = job.get("first", {"viewport": job.viewport, "ratio": ratio()})
	page.set_environment(Vector2(first.viewport[0], first.viewport[1]), false, false, job.get("hover", false))
	page.set_screen(first.ratio, Vector4())
	apply(page, unpack(bytes("batch")))
	for picture: Dictionary in job.get("pictures", []):
		var image := Image.new()
		image.load_png_from_buffer(read_file(picture.file))
		page.set_texture(int(picture.id), ImageTexture.create_from_image(image))
	return page


func used_fonts() -> Dictionary:
	var page := open_page()
	page.update_layout()
	var out := {"fonts": page.get_used_fonts()}
	page.free()
	return out


## The page on white. A window has the pixels of the screen, a viewport has exactly the size of the page.
func on_screen() -> Control:
	var screen := SubViewport.new()
	screen.size = Vector2i((Vector2(job.viewport[0], job.viewport[1]) * ratio()).round())
	screen.render_target_update_mode = SubViewport.UPDATE_ALWAYS
	root.add_child(screen)
	var white := ColorRect.new()
	white.size = screen.size
	screen.add_child(white)
	var page := open_page(screen)
	page.scale = Vector2.ONE * ratio()
	return page


func rects() -> Dictionary:
	var page := on_screen()
	var screen: SubViewport = page.get_parent()
	page.update_layout()
	page.paint()
	if job.has("first"):
		await process_frame
		# In the order of `SurfaceHost.setEnvironment()`.
		page.set_screen(ratio(), Vector4())
		page.set_environment(Vector2(job.viewport[0], job.viewport[1]), false, false, false)
		await process_frame
		page.update_layout()
		page.paint()
	if job.scrolls:
		# What the first paint shows must be on the screen before the scroll, as in an app.
		await process_frame
		for scroll in job.scrolls:
			page.scroll_element_to(int(scroll[0]), Vector2(0, scroll[1]))
		await process_frame
	if job.has("shots"):
		return {"shots": await shoot(page, screen)}
	var out := []
	var lines := []
	for id in range(1, int(job.ids) + 1):
		var r: Rect2 = page.get_element_rect(id)
		out.append([r.position.x, r.position.y, r.size.x, r.size.y])
		lines.append(Array(page.get_line_rects(id)))
	if job.has("leave"):
		await process_frame
		apply(page, unpack(Marshalls.base64_to_raw(job.leave)))
		# The first picture without it, long before everything is freed.
		await RenderingServer.frame_post_draw
		if job.has("next"):
			await process_frame
			apply(page, unpack(Marshalls.base64_to_raw(job.next)))
			var waiting := [page.take_stats().waiting]
			for moment: Signal in [RenderingServer.frame_pre_draw, RenderingServer.frame_post_draw]:
				await moment
				waiting.append(page.take_stats().waiting)
			page.free()
			return {"waiting": waiting}
	elif job.has("picture"):
		# A slow computer blurs one picture in a frame.
		for i in 30:
			await process_frame
	if job.has("picture"):
		screen.get_texture().get_image().save_png(job.picture)
	var answer := {"rects": out, "lines": lines, "stats": page.take_stats()}
	page.free()
	return answer


## Scrolls, uses the mouse, and takes a picture or only the scroll positions (number 10 of the metrics), one shot after the other.
func shoot(page: Control, screen: SubViewport) -> Array:
	var out := []
	# Else a viewport of its own gets no motion without a button.
	screen.notify_mouse_entered()
	var tries := 0
	while out.size() < job.shots.size():
		var shot: Dictionary = job.shots[out.size()]
		point(screen, "move", job.away[0], job.away[1], false)
		for i in len(job.scrollers):
			for more: int in [1, 0]:
				page.scroll_element_to(int(job.scrollers[i]), Vector2(0, shot.tops[i] + more))
		await create_timer(0.06).timeout
		var held := false
		var down := 0
		var took := 0
		for part: Array in shot.mouse:
			if part[0] == "down":
				down = Time.get_ticks_msec()
			point(screen, part[0], part[1], part[2], held)
			if part[0] == "up":
				took = Time.get_ticks_msec() - down
			held = held and part[0] != "up" or part[0] == "down"
			await process_frame
			await process_frame
		# On a busy computer it would turn more pages.
		if took > job.longest and tries < 100:
			tries += 1
			await create_timer(0.5).timeout
			continue
		await create_timer(shot.wait).timeout
		out.append(job.scrollers.map(func(id: float) -> float: return page.get_metrics(int(id))[10]))
		if shot.has("picture"):
			screen.get_texture().get_image().save_png(shot.picture)
	page.free()
	return out


## The left button or only the mouse, at a place of the page.
func point(screen: Viewport, what: String, x: float, y: float, held: bool) -> void:
	var event: InputEventMouse = InputEventMouseMotion.new() if what == "move" else InputEventMouseButton.new()
	event.button_mask = MOUSE_BUTTON_MASK_LEFT if what == "down" or (held and what != "up") else 0
	event.position = Vector2(x, y) * ratio()
	if event is InputEventMouseButton:
		event.button_index = MOUSE_BUTTON_LEFT
		event.pressed = what == "down"
	screen.push_input(event)


func timed(what: Callable) -> float:
	var start := Time.get_ticks_usec()
	what.call()
	return (Time.get_ticks_usec() - start) / 1000.0


func median(values: Array) -> float:
	values.sort()
	return values[values.size() / 2]


## Median render time of a frame while the page scrolls by `step` pixels a frame.
func frame_time(page: Control, step: float) -> float:
	var viewport := root.get_viewport_rid()
	RenderingServer.viewport_set_measure_render_time(viewport, true)
	var samples := []
	for i in 90:
		page.scroll_element_to(1, Vector2(NAN, i * step), 1)
		await process_frame
		if i >= 10:
			samples.append(RenderingServer.viewport_get_measured_render_time_cpu(viewport) + RenderingServer.viewport_get_measured_render_time_gpu(viewport))
	return median(samples)


func bench() -> Dictionary:
	if job.get("warm", ""):
		warm = surface()
		var call := timed(func() -> void: warm.warm_fonts(job.warm))
		print("warm_fonts: %.1f ms" % call)
		await create_timer(1.0).timeout
	var ua := bytes("ua")
	var table := bytes("table")
	var batch := unpack(bytes("batch"))
	var samples := {"load": [], "apply": [], "cascade": [], "layout": [], "paint": []}
	var first := {}
	var memory := {}
	var page: Control
	for round_index in int(job.rounds):
		if page:
			page.free()
		page = first_surface()
		root.add_child(page)
		var step := {}
		var start := Time.get_ticks_usec()
		step.load = timed(func() -> void:
			page.load_table(ua, true)
			page.load_table(table, false)
			page.set_environment(Vector2(job.viewport[0], job.viewport[1]), false, false, false)
			page.set_screen(ratio(), Vector4()))
		var heap: int = page.get_heap_bytes()
		var godot := int(Performance.get_monitor(Performance.MEMORY_STATIC))
		step.apply = timed(func() -> void: apply(page, batch))
		step.cascade = timed(func() -> void: page.restyle())
		step.layout = timed(func() -> void: page.update_layout())
		step.paint = timed(func() -> void: page.paint())
		memory = {"core": page.get_heap_bytes() - heap, "godot": int(Performance.get_monitor(Performance.MEMORY_STATIC)) - godot, "sheet": heap}
		if round_index == 0:
			first = step.duplicate()
			# Includes the wait for the display.
			await RenderingServer.frame_post_draw
			first.shown = (Time.get_ticks_usec() - start) / 1000.0
		for key: String in step:
			samples[key].append(step[key])
	var mount := {}
	for key: String in samples:
		mount[key] = median(samples[key])
	var mount_stats: Dictionary = page.take_stats()
	var changes := {}
	for change: Dictionary in job.changes:
		var on := unpack(read_file(change.on))
		var off := unpack(read_file(change.off))
		var parts := {"apply": [], "cascade": [], "layout": [], "paint": [], "total": []}
		var stats := {}
		for i in 41:
			var data := on if i % 2 == 0 else off
			var a := timed(func() -> void: apply(page, data))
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
	var frames := {"still": await frame_time(page, 0.0), "scroll": await frame_time(page, 7.0)}
	# One step is too short for the clock, so time many.
	page.scroll_element_to(1, Vector2(NAN, 0.0), 1)
	page.paint()
	frames.scroll_step = timed(func() -> void:
		for i in 1000:
			page.scroll_element_to(1, Vector2(NAN, i + 1.0), 1)
			page.paint()) / 1000.0
	frames.scrolled = page.get_metrics(1)[10]
	page.free()
	return {"first": first, "mount": mount, "memory": memory, "stats": mount_stats, "changes": changes, "frames": frames}


## Mounts the page `mounts` times, then applies each of `steps` as a list does that gives its cells other items.
## The times are in milliseconds: [batch, styles, layout, paint].
func reuse() -> Dictionary:
	var page: Control
	var mounts := []
	var times := []
	var measure := func(target: Control, batch: Array) -> Array:
		return [
			timed(func() -> void: apply(target, batch)),
			timed(func() -> void: target.restyle()),
			timed(func() -> void: target.update_layout()),
			timed(func() -> void: target.paint()),
		]
	for i in int(job.mounts):
		if page:
			page.free()
		page = surface()
		root.add_child(page)
		page.load_table(bytes("ua"), true)
		page.load_table(bytes("table"), false)
		page.set_environment(Vector2(job.viewport[0], job.viewport[1]), false, false, false)
		page.set_screen(ratio(), Vector4())
		mounts.append(measure.call(page, unpack(bytes("batch"))))
	await process_frame
	var memory := int(Performance.get_monitor(Performance.MEMORY_STATIC))
	for step: String in job.steps:
		times.append(measure.call(page, unpack(Marshalls.base64_to_raw(step))))
	await swept(page)
	memory = int(Performance.get_monitor(Performance.MEMORY_STATIC)) - memory
	var rects := boxes_of(page)
	var stats: Dictionary = page.take_stats()
	page.free()
	return {"mounts": mounts, "times": times, "memory": memory, "rects": rects, "stats": stats}


## x, y, width and height of each element. The size is -1 without a box.
func boxes_of(page: Control) -> Array:
	var boxes := []
	for id in range(1, int(job.ids) + 1):
		var box: Rect2 = page.get_element_rect(id)
		boxes.append_array([box.position.x, box.position.y, box.size.x, box.size.y])
	return boxes


## Waits until the surface has freed everything that is gone. Returns how much waited after each frame.
func swept(page: Control) -> Array:
	var waiting := [page.take_stats().waiting]
	while waiting[-1] > 0:
		await process_frame
		waiting.append(page.take_stats().waiting)
	return waiting


## The page goes and comes again `visits` times on one surface, as when the user opens another page and goes back. Then the
## surface leaves the tree, and at last it is freed, both while things wait.
func visits() -> Dictionary:
	var page := open_page()
	var again := unpack(Marshalls.base64_to_raw(job.again))
	var gone := unpack(Marshalls.base64_to_raw(job.leave))
	var pictures := [0]
	page.connect("picture_changed", func() -> void: pictures[0] += 1)
	var memory := []
	var waiting := []
	var changed := []
	for i in int(job.visits):
		await process_frame
		await process_frame
		pictures[0] = 0
		apply(page, gone)
		waiting = await swept(page)
		await process_frame
		changed.append(pictures[0])
		memory.append([page.get_heap_bytes(), int(Performance.get_monitor(Performance.MEMORY_STATIC))])
		apply(page, again)
	await process_frame
	await process_frame
	apply(page, gone)
	var before: int = page.take_stats().waiting
	# A script can change the page and ask for its layout again and again before the next frame.
	var most := 0
	for i in 10:
		apply(page, again)
		page.update_layout()
		page.paint()
		apply(page, gone)
		most = maxi(most, page.take_stats().waiting)
	root.remove_child(page)
	var outside := [before, page.take_stats().waiting]
	apply(page, again)
	apply(page, gone)
	outside.append(page.take_stats().waiting)
	root.add_child(page)
	apply(page, again)
	await process_frame
	await process_frame
	apply(page, gone)
	before = page.take_stats().waiting
	page.free()
	return {"memory": memory, "waiting": waiting, "changed": changed, "most": most, "outside": outside, "freed": before}


## What does not show of a long page is drawn after the picture. For each of `cases` the picture before that, the one after it
## and the one of a page that had everything when the change came: whether they are the same. `table` (new styles, as the hot
## update during development sends them), `apply` and `scroll` come between the paint and the picture. `like` is the first case
## that looks the same.
func long_page() -> Dictionary:
	var out := {}
	var looks := {}
	var rest := await resting()
	for name: String in job.cases:
		var case: Dictionary = job.cases[name]
		var pictures := []
		var states := []
		for waits: bool in [true, false]:
			var page := on_screen()
			# They fade by the clock.
			page.set_scrollbars(false)
			var changes := []
			page.connect("picture_changed", func() -> void: changes.append(Engine.get_process_frames()))
			if not waits:
				await drawn(page)
			await RenderingServer.frame_pre_draw
			var state := {"late": page.take_stats().late}
			if case.has("table"):
				page.clear_tables()
				page.load_table(bytes("ua"), true)
				page.load_table(read_file(case.table), false)
			if case.has("apply"):
				apply(page, unpack(Marshalls.base64_to_raw(case.apply)))
			if case.has("scroll"):
				page.scroll_element_to(int(case.scroll[0]), Vector2(0, case.scroll[1]))
			await RenderingServer.frame_post_draw
			if case.has("apply") or case.has("table"):
				# This picture is still the one before the change.
				await RenderingServer.frame_post_draw
			pictures.append(picture_of(page))
			state.after = page.take_stats().late
			var count := changes.size()
			await drawn(page)
			state.changes = changes.size() - count
			pictures.append(picture_of(page))
			states.append(state)
			page.get_parent().free()
		var others := pictures.map(func(picture: PackedByteArray) -> String: return difference(picture, pictures[-1]))
		looks[name] = pictures[-1]
		var like: String = looks.keys().filter(func(other: String) -> bool: return looks_like(looks[other], pictures[-1]))[0]
		out[name] = {"others": others, "like": like, "states": states}
	return {"cases": out, "rest": rest}


## Waits until everything is drawn, and then for some more frames.
func drawn(page: Control) -> void:
	await process_frame
	while page.take_stats().late:
		await process_frame
	for i in 3:
		await process_frame


func picture_of(page: Control) -> PackedByteArray:
	return page.get_viewport().get_texture().get_image().get_data()


## Two pictures of the same page can differ by this much of 255. A Mac without a graphics card, as in CI, draws with the software
## renderer of macOS, and that one rounds some pixels in one frame up and in another one down, also when nothing changes.
## Whatever is missing differs by far more.
const ROUNDING := 1


func looks_like(one: PackedByteArray, two: PackedByteArray) -> bool:
	if one == two:
		return true
	if one.size() != two.size():
		return false
	for i in one.size():
		if absi(one[i] - two[i]) > ROUNDING:
			return false
	return true


## How many pixels of a picture are not those of another one, in which rectangle, by how much at most, and one of them. Empty when
## the pictures are the same.
func difference(one: PackedByteArray, two: PackedByteArray) -> String:
	if looks_like(one, two):
		return ""
	var width := roundi(job.viewport[0] * ratio())
	var size := one.size() / (width * roundi(job.viewport[1] * ratio()))
	var count := 0
	var most := 0
	var place := Rect2i()
	var example := ""
	for start in range(0, mini(one.size(), two.size()), size):
		var far := 0
		for i in range(start, start + size):
			far = maxi(far, absi(one[i] - two[i]))
		if far <= ROUNDING:
			continue
		var at := Rect2i(start / size % width, start / size / width, 1, 1)
		place = at if count == 0 else place.merge(at)
		count += 1
		if far > most:
			most = far
			example = "%s is %s and not %s" % [at.position, one.slice(start, start + size), two.slice(start, start + size)]
	return "%d pixels in %s, at most %d of 255: %s" % [count, place, most, example]


## The low processor mode of Godot, which draws nothing while nothing changes: whether something waits when the first picture
## is drawn, how many frames went by until nothing waited, and how many pictures Godot drew until then, 5 and 65 frames later.
func resting() -> Dictionary:
	OS.low_processor_usage_mode = true
	var page := open_page()
	await RenderingServer.frame_pre_draw
	var first := Engine.get_frames_drawn()
	var waits: bool = page.take_stats().late
	var frames := 0
	while page.take_stats().late and frames < 100:
		frames += 1
		await process_frame
	var pictures := [Engine.get_frames_drawn() - first]
	for count: int in [5, 60]:
		for i in count:
			await process_frame
		pictures.append(Engine.get_frames_drawn() - first)
	page.free()
	OS.low_processor_usage_mode = false
	return {"waits": waits, "frames": frames, "pictures": pictures}


## Boxes and lines of the page after each of `steps`: a "batch", the "ratio" of another screen or one more "font".
func texts() -> Dictionary:
	var page := open_page()
	var looks := []
	var look := func() -> void:
		page.update_layout()
		page.paint()
		var lines := []
		for id in range(1, int(job.ids) + 1):
			lines.append(Array(page.get_line_rects(id)))
		looks.append({"rects": boxes_of(page), "lines": lines, "stats": page.take_stats()})
	look.call()
	for step: Dictionary in job.steps:
		if step.has("ratio"):
			page.set_screen(step.ratio, Vector4())
		if step.has("font"):
			page.add_font(step.font.family, read_file(step.font.file))
		if step.has("batch"):
			apply(page, unpack(Marshalls.base64_to_raw(step.batch)))
		page.update_layout()
		await swept(page)
		look.call()
	page.free()
	return {"looks": looks}


## Red and green squares of a size that no blur of the page leaves visible.
func squares(size: Vector2i) -> ImageTexture:
	var image := Image.create_empty(size.x, size.y, false, Image.FORMAT_RGB8)
	image.fill(Color.RED)
	for y in range(0, size.y, 32):
		for x in range((y / 32 % 2) * 32, size.x, 64):
			image.fill_rect(Rect2i(x, y, 32, 32), Color.GREEN)
	return ImageTexture.create_from_image(image)


## Pixels in the pure colours of the squares, on every seventh place.
func sharp_pixels() -> int:
	var image := root.get_texture().get_image()
	var count := 0
	for y in range(0, image.get_height(), 7):
		for x in range(0, image.get_width(), 7):
			var c := image.get_pixel(x, y)
			count += int(c.b < 0.1 and maxf(c.r, c.g) > 0.9 and minf(c.r, c.g) < 0.1)
	return count


## Performs `job.steps` and looks at every frame after each: the sharp pixels, and the time that `paint` took.
func blur() -> Dictionary:
	var white := ColorRect.new()
	white.size = root.get_visible_rect().size
	root.add_child(white)
	var page := open_page()
	# Then only the calls below work, and the clock sees all of it.
	page.set_process_internal(false)
	for id: float in job.cards:
		page.set_texture(int(id), squares(Vector2i(job.texture[0], job.texture[1])))
	var out := []
	for step: Dictionary in job.steps:
		if step.has("data"):
			apply(page, unpack(Marshalls.base64_to_raw(step.data)))
		var sharp := []
		var times := []
		for i in job.cards.size() + 4:
			times.append(timed(func() -> void:
				page.update_layout()
				page.paint()))
			await RenderingServer.frame_post_draw
			sharp.append(sharp_pixels())
			await process_frame
		out.append({"name": step.name, "sharp": sharp, "times": times})
	var frames := {"still": await frame_time(page, 0.0), "scroll": await frame_time(page, 7.0)}
	page.free()
	white.free()
	return {"steps": out, "frames": frames}


## Performs `job.steps` with real input events and returns the events and states after each step.
func input() -> Dictionary:
	var page := open_page()
	var seen := []
	job.calls = []
	page.set_event_listener(func(json: String) -> bool:
		var event: Dictionary = JSON.parse_string(json)
		job.calls.append(event.type)
		seen.append("%s:%d" % [event.type, event.target])
		if job.get("buttons", false) and event.has("buttons"):
			seen[-1] += " %d %d" % [event.button, event.buttons]
		return event.type in job.prevent)
	for type: String in job.listen:
		page.listen(1, type, true)
	# How often the picture changed, and how often Godot would draw no frame for it in its low processor mode.
	var pictures := [0, 0]
	page.connect("picture_changed", func() -> void:
		pictures[0] += 1
		pictures[1] += int(not RenderingServer.has_changed()))
	if job.has("covers"):
		# Then `has_changed` is only about the picture of this frame.
		process_frame.connect(RenderingServer.force_draw.bind(false))
	await process_frame
	var out := []
	for step: Dictionary in job.steps:
		seen.clear()
		pictures.fill(0)
		await perform(page, step)
		var states := {}
		for id: float in job.texts:
			states[str(int(id))] = page.get_text_state(int(id))
		var values := {}
		for value: Array in job.get("values", []):
			values["%d %s" % [value[0], value[1]]] = page.get_computed_value(int(value[0]), value[1])
		var held := {}
		if is_instance_valid(control) and control.is_inside_tree():
			var at := control.get_global_rect()
			held = {"rect": [at.position.x, at.position.y, at.size.x, at.size.y], "visible": control.is_visible_in_tree(), "pressed": presses}
		out.append({"busy": busy, "cursor": page.mouse_default_cursor_shape, "holders": late.get_reference_count() if late else 0, "closed": closed, "values": values, "control": held, "alive": is_instance_valid(control), "events": seen.duplicate(), "focused": page.get_focused_element(), "texts": states, "scroll": page.get_metrics(int(job.scroller))[10], "aside": page.get_metrics(int(job.texts[0]))[9] if job.texts else 0.0})
		if job.has("covers"):
			var caret: Rect2 = page.get_caret_rect()
			out[-1].merge({"pictures": pictures[0], "unseen": pictures[1], "caret": [caret.position.x, caret.position.y, caret.size.x, caret.size.y], "places": places, "covers": job.covers.map(func(at: Array) -> bool: return page.covers(Vector2(at[0], at[1])))})
		if job.get("selection", false):
			out[-1].merge({"selection": Array(page.get_selection()), "selected": page.get_selected_text(), "boxes": boxes, "handled": handled})
	if job.has("covers"):
		process_frame.disconnect(RenderingServer.force_draw.bind(false))
	page.free()
	if control:
		# The surface must leave the control to its owner.
		out.append({"alive": is_instance_valid(control)})
		if is_instance_valid(control):
			control.free()
	return {"steps": out}


func send(event: InputEvent, at: Array = []) -> void:
	if at:
		event.position = Vector2(at[0], at[1])
	root.push_input(event)


## A finger in the queue of Godot: it goes down, moves (without `pressed`) or up.
func finger(at: Array, y: float, pressed: Variant = null) -> void:
	var event: InputEvent = InputEventScreenDrag.new() if pressed == null else InputEventScreenTouch.new()
	if pressed != null:
		event.pressed = pressed
	event.position = Vector2(at[0], y)
	Input.parse_input_event(event)


func perform(page: Control, step: Dictionary) -> void:
	match step.do:
		"wait":
			await create_timer(step.seconds).timeout
		"apply":
			apply(page, unpack(Marshalls.base64_to_raw(step.data)))
		"control":
			# Not a Button: that wants a hovering mouse, which does not exist without a window.
			control = Control.new()
			control.gui_input.connect(func(event: InputEvent) -> void: presses += int(event is InputEventMouseButton and event.pressed))
			page.set_control(int(step.id), control)
		"click":
			# A move between press and release: Godot gives the buttons there as a mask, too.
			var index := int(step.get("button", MOUSE_BUTTON_LEFT)) as MouseButton
			var mask := 1 << (index - 1)
			for pressed: bool in [true, false]:
				var event := InputEventMouseButton.new()
				event.button_index = index
				event.button_mask = mask if pressed else 0
				event.pressed = pressed
				send(event, step.at)
				if pressed and step.has("button"):
					var move := InputEventMouseMotion.new()
					move.button_mask = mask
					send(move, step.at)
		"tap":
			for pressed: bool in [true, false]:
				var event := InputEventScreenTouch.new()
				event.pressed = pressed
				send(event, step.at)
		"slow tap":
			# The release is in the queue of Godot while a script of the same frame works for longer than a long press.
			for pressed: bool in [true, false]:
				var event := InputEventScreenTouch.new()
				event.pressed = pressed
				event.position = Vector2(step.at[0], step.at[1])
				Input.parse_input_event(event)
				if not pressed:
					OS.delay_msec(600)
				await process_frame
		"drag":
			var from := Vector2(step.at[0], step.at[1])
			var touch := InputEventScreenTouch.new()
			touch.pressed = true
			send(touch, step.at)
			for i in range(1, 7):
				await process_frame
				var event := InputEventScreenDrag.new()
				var at := from + Vector2(step.by[0], step.by[1]) * i / 6.0
				send(event, [at.x, at.y])
			var up := InputEventScreenTouch.new()
			send(up, [from.x + step.by[0], from.y + step.by[1]])
			await create_timer(step.wait).timeout
		"busy":
			# A finger drags and throws a box while a script works, which asks for pictures as the JavaScript runtime does.
			finger(step.at, step.at[1], true)
			for i in range(1, 4):
				await process_frame
				finger(step.at, step.at[1] - 10.0 * i)
			await process_frame
			await process_frame
			var drawn := [0]
			var count := func() -> void: drawn[0] += 1
			RenderingServer.frame_post_draw.connect(count)
			var calls: int = job.calls.size()
			# The picture is a whole frame old, but the script only begins.
			OS.delay_msec(16)
			page.glide()
			busy = {"tops": [], "drawn": 0, "events": 0, "early": drawn[0]}
			for i in 12:
				if i < 5:
					finger(step.at, step.at[1] - 40.0 - 10.0 * i)
				elif i == 5:
					finger(step.at, step.at[1] - 80.0, false)
				OS.delay_msec(16)
				page.glide()
				# The picture is new, so there is no other one yet.
				page.glide()
				busy.tops.append(page.get_metrics(int(job.scroller))[10])
			busy.drawn = drawn[0]
			busy.events = job.calls.size() - calls
			RenderingServer.frame_post_draw.disconnect(count)
			await create_timer(step.wait).timeout
		"hide":
			# The surface goes while a finger is on it, so Godot sends no release.
			var event := InputEventScreenTouch.new()
			event.pressed = true
			send(event, step.at)
			page.hide()
			await process_frame
			page.show()
		"late":
			# A picture that arrives after its element went.
			late = ImageTexture.create_from_image(Image.create_empty(4, 4, false, Image.FORMAT_RGBA8))
			page.set_texture(int(step.id), late)
		"close":
			# An app that closes its document inside an event.
			page.set_event_listener(func(_json: String) -> bool:
				closed += 1
				page.set_event_listener(Callable())
				return false)
			await perform(page, {"do": "tap", "at": step.at})
		"move":
			send(InputEventMouseMotion.new(), step.at)
		"rehang":
			# The surface goes out of the tree and comes back while a button is down.
			root.remove_child(page)
			root.add_child(page)
		"mouse":
			# Events of one drag: what happens, where, and then the number of the button and whether Shift is down.
			var down := 0
			for part: Array in step.events:
				if part[0] == "leave":
					# The keyboard goes to another window, as `Window::_event_callback` tells it.
					root.propagate_notification(Node.NOTIFICATION_WM_WINDOW_FOCUS_OUT)
					continue
				var index := int(part[3]) as MouseButton
				var event: InputEventMouse = InputEventMouseMotion.new() if part[0] == "move" else InputEventMouseButton.new()
				var bit := 1 << (index - 1)
				if event is InputEventMouseButton:
					down = down | bit if part[0] == "down" else down & ~bit
				event.button_mask = bit if part[0] == "move" else down
				event.shift_pressed = part[4]
				if event is InputEventMouseButton:
					event.button_index = index
					event.pressed = part[0] == "down"
				send(event, [part[1], part[2]])
		"select":
			page.set_selection(int(step.ends[0]), int(step.ends[1]), int(step.ends[2]), int(step.ends[3]))
		"boxes":
			boxes = Array(page.get_text_rects(int(step.ends[0]), int(step.ends[1]), int(step.ends[2]), int(step.ends[3])))
		"scrollbars":
			page.set_scrollbars(step.on)
		"wheel":
			var event := InputEventMouseButton.new()
			event.button_index = MOUSE_BUTTON_WHEEL_UP if step.get("up", false) else MOUSE_BUTTON_WHEEL_DOWN
			event.factor = step.get("factor", 1.0)
			event.shift_pressed = step.get("shift", false)
			event.pressed = true
			send(event, step.at)
			await create_timer(step.wait).timeout
		"pan":
			# Through `Input`, as from the system: Godot 4.8 gives it to the window twice.
			root.content_scale_factor = step.scale
			for delta: float in step.deltas:
				var event := InputEventPanGesture.new()
				event.position = Vector2(step.at[0], step.at[1])
				event.delta = Vector2(0, delta)
				Input.parse_input_event(event)
			await create_timer(step.wait).timeout
		"key":
			for pressed: bool in [true, false]:
				var event := InputEventKey.new()
				event.keycode = OS.find_keycode_from_string(step.key) as Key
				event.physical_keycode = event.keycode
				event.shift_pressed = step.get("shift", false)
				event.command_or_control_autoremap = step.get("command", false)
				event.pressed = pressed
				send(event)
				if pressed:
					handled = root.is_input_handled()
		"type":
			for character: String in step.text:
				var event := InputEventKey.new()
				event.keycode = character.to_upper().unicode_at(0) as Key
				event.unicode = character.unicode_at(0)
				event.pressed = true
				send(event)
		"edit":
			page.edit_text(int(step.id), step.type, step.text)
		"pick":
			# The colour picker is a window of its own, a child of the surface.
			for popup: Node in page.get_children(true):
				if popup is PopupPanel:
					var picker: ColorPicker = popup.get_child(0)
					picker.color_changed.emit(Color.html(step.color))
					popup.hide()
		"place":
			# Windows of the system, one of them away from the corner of the screen: the surface knows its place in the window and
			# leaves out the place of the window.
			var before := [root.gui_embed_subwindows, root.position, root.content_scale_factor, page.position]
			root.gui_embed_subwindows = false
			root.position = Vector2i(300, 200)
			root.content_scale_factor = 1.5
			page.position = Vector2(20, 10)
			for transform: Transform2D in [page.get_window_transform(), page.get_screen_transform()]:
				places.append("%s %s" % [transform.get_origin(), transform.get_scale()])
			page.position = before[3]
			root.content_scale_factor = before[2]
			root.position = before[1]
			root.gui_embed_subwindows = before[0]
		"value":
			page.set_text_value(int(step.id), step.text)
		"focus":
			page.focus_element(int(step.id))
		"caret":
			page.set_text_selection(int(step.id), int(step.to), int(step.to))
	await process_frame
	await process_frame
