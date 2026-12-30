#include "semantics.h"

#include <godot_cpp/classes/engine.hpp>
#include <godot_cpp/variant/rect2.hpp>
#include <godot_cpp/variant/string.hpp>

#include <algorithm>
#include <utility>

namespace godot {

namespace {

/// `AccessibilityServer.AccessibilityFlags`.
enum Flag { FLAG_MULTISELECTABLE = 1, FLAG_REQUIRED = 2, FLAG_BUSY = 4, FLAG_MODAL = 5, FLAG_READONLY = 7, FLAG_DISABLED = 8, FLAG_CLIPS_CHILDREN = 9 };

/// `AccessibilityServer.AccessibilityAction`.
enum Action {
	ACTION_CLICK = 0,
	ACTION_FOCUS = 1,
	ACTION_BLUR = 2,
	ACTION_COLLAPSE = 3,
	ACTION_EXPAND = 4,
	ACTION_DECREMENT = 5,
	ACTION_INCREMENT = 6,
	ACTION_SCROLL_DOWN = 12,
	ACTION_SCROLL_LEFT = 14,
	ACTION_SCROLL_RIGHT = 15,
	ACTION_SCROLL_UP = 16,
	ACTION_SCROLL_INTO_VIEW = 17,
	ACTION_SET_SCROLL_OFFSET = 19,
	ACTION_SET_VALUE = 20,
};

/// `AccessibilityServer.ROLE_STATIC_TEXT`.
constexpr uint32_t STATIC_TEXT = 4;

enum Text { NAME, DESCRIPTION, VALUE, PLACEHOLDER, LANGUAGE, ROLE, URL };

} // namespace

/// The bindings are older than this class of Godot 4.8, so its methods are called by their names.
Object *Semantics::server() {
	static const StringName name("AccessibilityServer");
	Engine *engine = Engine::get_singleton();
	return engine->has_singleton(name) ? engine->get_singleton(name) : nullptr;
}

std::vector<uint32_t> &Semantics::children_of(uint32_t id) {
	return id == 0 ? tops : elements[id].children;
}

void Semantics::drop(Object *server, uint32_t id) {
	// The server frees what is below an element with it.
	server->call("free_element", elements[id].rid);
	std::vector<uint32_t> open = { id };
	while (!open.empty()) {
		const uint32_t next = open.back();
		open.pop_back();
		const Element &element = elements[next];
		open.insert(open.end(), element.children.begin(), element.children.end());
		elements.erase(next);
	}
}

bool Semantics::read(VgcssEngine *engine) {
	Object *server = Semantics::server();
	if (server == nullptr) {
		return false;
	}
	const VgcssAccessNode *found;
	const uint8_t *letters;
	const size_t count = vgcss_access_tree(engine, &found, &letters);
	size_t length = 0;
	for (size_t i = 0; i < count; i++) {
		for (const uint32_t(&part)[2] : found[i].texts) {
			length = std::max(length, size_t(part[0]) + part[1]);
		}
	}
	nodes.assign(found, found + count);
	text.assign(reinterpret_cast<const char *>(letters), length);

	HashMap<uint32_t, std::vector<uint32_t>> next;
	next[0] = {};
	HashMap<uint32_t, uint32_t> parents;
	bool news = false;
	for (const VgcssAccessNode &node : nodes) {
		next[node.parent].push_back(node.id);
		parents[node.id] = node.parent;
		const Element *old = elements.getptr(node.id);
		news = news || old == nullptr || old->hash != node.hash;
	}
	// What stays keeps its order, because the server has no call to move an element.
	std::vector<uint32_t> lost;
	std::vector<uint32_t> places = { 0 };
	for (const KeyValue<uint32_t, Element> &entry : elements) {
		places.push_back(entry.key);
	}
	for (const uint32_t place : places) {
		std::vector<uint32_t> &children = children_of(place);
		const std::vector<uint32_t> *wanted = next.getptr(place);
		HashMap<uint32_t, size_t> order;
		if (wanted != nullptr) {
			for (size_t i = 0; i < wanted->size(); i++) {
				order[(*wanted)[i]] = i + 1;
			}
		}
		size_t last = 0;
		const size_t before = children.size();
		children.erase(std::remove_if(children.begin(), children.end(), [&](uint32_t child) {
			const size_t *at = order.getptr(child);
			if (at == nullptr || *at < last) {
				lost.push_back(child);
				return true;
			}
			last = *at;
			return false;
		}),
				children.end());
		if (children.size() != before) {
			news = true;
			if (Element *element = elements.getptr(place)) {
				// The server learns of the shorter list only with the state of the parent.
				element->hash = 0;
			}
		}
	}
	for (const uint32_t id : lost) {
		if (elements.has(id)) {
			drop(server, id);
		}
	}
	waits = waits || news;
	return news;
}

void Semantics::write(const RID &owner, const Callable &act) {
	Object *server = Semantics::server();
	if (server == nullptr || !waits) {
		return;
	}
	waits = false;
	HashMap<uint32_t, size_t> filled;
	for (const VgcssAccessNode &node : nodes) {
		Element *parent = elements.getptr(node.parent);
		if (node.parent != 0 && parent == nullptr) {
			continue;
		}
		const size_t at = filled[node.parent]++;
		if (!elements.has(node.id)) {
			Element made;
			made.parent = node.parent;
			made.rid = server->call("create_sub_element", node.parent == 0 ? owner : parent->rid, node.role, int64_t(at));
			std::vector<uint32_t> &siblings = children_of(node.parent);
			siblings.insert(siblings.begin() + std::min(at, siblings.size()), node.id);
			if (parent != nullptr) {
				parent->hash = 0;
			}
			elements[node.id] = made;
		}
	}
	for (const VgcssAccessNode &node : nodes) {
		Element *element = elements.getptr(node.id);
		if (element != nullptr && element->hash != node.hash) {
			element->hash = node.hash;
			describe(server, element->rid, node, act);
		}
	}
}

String Semantics::part(const VgcssAccessNode &node, int which) const {
	return String::utf8(text.data() + node.texts[which][0], int64_t(node.texts[which][1]));
}

/// The server forgets the state of an element with each update, so all of it is told.
void Semantics::describe(Object *server, const RID &rid, const VgcssAccessNode &node, const Callable &act) const {
	using namespace vgcss;
	server->call("update_set_role", rid, node.role);
	// AccessKit reads the text of a label from its value.
	server->call(node.role == STATIC_TEXT ? "update_set_value" : "update_set_name", rid, part(node, NAME));
	server->call("update_set_bounds", rid, Rect2(node.rect[0], node.rect[1], node.rect[2], node.rect[3]));

	const std::pair<int, const char *> texts[] = { { DESCRIPTION, "update_set_description" }, { VALUE, "update_set_value" },
		{ PLACEHOLDER, "update_set_placeholder" }, { LANGUAGE, "update_set_language" }, { ROLE, "update_set_role_description" }, { URL, "update_set_url" } };
	for (const auto &[which, method] : texts) {
		if (node.texts[which][1] > 0) {
			server->call(method, rid, part(node, which));
		}
	}

	const std::pair<uint32_t, int> flags[] = { { ACCESS_DISABLED, FLAG_DISABLED }, { ACCESS_MODAL, FLAG_MODAL }, { ACCESS_REQUIRED, FLAG_REQUIRED },
		{ ACCESS_READ_ONLY, FLAG_READONLY }, { ACCESS_BUSY, FLAG_BUSY }, { ACCESS_CLIPS, FLAG_CLIPS_CHILDREN }, { ACCESS_MULTIPLE, FLAG_MULTISELECTABLE } };
	for (const auto &[bit, flag] : flags) {
		if (node.flags & bit) {
			server->call("update_set_flag", rid, flag, true);
		}
	}
	const auto is = [&](uint32_t bit) { return (node.flags & bit) != 0; };
	if (is(ACCESS_CHECKABLE)) {
		server->call("update_set_checked", rid, is(ACCESS_CHECKED));
	}
	if (is(ACCESS_SELECTABLE)) {
		server->call("update_set_list_item_selected", rid, is(ACCESS_SELECTED));
	}
	if (is(ACCESS_EXPANDABLE)) {
		server->call("update_set_list_item_expanded", rid, is(ACCESS_EXPANDED));
	}
	if (is(ACCESS_NUMERIC)) {
		server->call("update_set_num_value", rid, node.numbers[0]);
		server->call("update_set_num_range", rid, node.numbers[1], node.numbers[2]);
		if (node.numbers[3] > 0.0) {
			server->call("update_set_num_step", rid, node.numbers[3]);
		}
	}
	if (node.place[0] >= 0) {
		server->call("update_set_list_item_index", rid, node.place[0]);
	}
	if (node.place[1] >= 0) {
		server->call("update_set_list_item_count", rid, node.place[1]);
	}
	if (node.level > 0) {
		server->call("update_set_list_item_level", rid, node.level);
	}
	if (node.live > 0) {
		server->call("update_set_live", rid, node.live);
	}
	if (node.popup > 0) {
		server->call("update_set_popup_type", rid, node.popup - 1);
	}

	const auto can = [&](Action action) { server->call("update_add_action", rid, action, act.bind(node.id, action)); };
	can(ACTION_SCROLL_INTO_VIEW);
	if (is(ACCESS_CLIPS)) {
		server->call("update_set_scroll_x", rid, node.scroll[0]);
		server->call("update_set_scroll_x_range", rid, 0.0, node.scroll[2]);
		server->call("update_set_scroll_y", rid, node.scroll[1]);
		server->call("update_set_scroll_y_range", rid, 0.0, node.scroll[3]);
		can(ACTION_SET_SCROLL_OFFSET);
		// Half a pixel is a rounding rest.
		const std::pair<bool, Action> ways[] = { { node.scroll[0] > 0.5f, ACTION_SCROLL_LEFT }, { node.scroll[0] < node.scroll[2] - 0.5f, ACTION_SCROLL_RIGHT },
			{ node.scroll[1] > 0.5f, ACTION_SCROLL_UP }, { node.scroll[1] < node.scroll[3] - 0.5f, ACTION_SCROLL_DOWN } };
		for (const auto &[open, action] : ways) {
			if (open) {
				can(action);
			}
		}
	}
	if (is(ACCESS_DISABLED)) {
		return;
	}
	if (is(ACCESS_FOCUSABLE)) {
		can(ACTION_FOCUS);
		can(ACTION_BLUR);
	}
	if (is(ACCESS_CLICKABLE)) {
		can(ACTION_CLICK);
	}
	if (is(ACCESS_EXPANDABLE)) {
		can(is(ACCESS_EXPANDED) ? ACTION_COLLAPSE : ACTION_EXPAND);
	}
	if (is(ACCESS_ADJUSTABLE)) {
		can(ACTION_INCREMENT);
		can(ACTION_DECREMENT);
	}
	if (is(ACCESS_ADJUSTABLE) || is(ACCESS_EDITABLE)) {
		can(ACTION_SET_VALUE);
	}
}

void Semantics::forget() {
	elements.clear();
	tops.clear();
	nodes.clear();
	waits = false;
}

RID Semantics::element(uint32_t id) const {
	const Element *element = elements.getptr(id);
	return element == nullptr ? RID() : element->rid;
}

} // namespace godot
