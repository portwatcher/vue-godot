#pragma once

#include "core.h"

#include <godot_cpp/classes/object.hpp>
#include <godot_cpp/templates/hash_map.hpp>
#include <godot_cpp/variant/callable.hpp>
#include <godot_cpp/variant/rid.hpp>

#include <string>
#include <vector>

namespace godot {

/// Gives the document to `AccessibilityServer`, which hands it to TalkBack, VoiceOver and the like. It works only while one of them
/// listens.
class Semantics {
	struct Element {
		RID rid;
		uint32_t parent = 0;
		/// Of the state that the server has. 0 is no state yet.
		uint64_t hash = 0;
		std::vector<uint32_t> children;
	};

	HashMap<uint32_t, Element> elements;
	/// Those that are in no other.
	std::vector<uint32_t> tops;
	/// The last tree, which `write` gives to the server.
	std::vector<VgcssAccessNode> nodes;
	std::string text;
	bool waits = false;

	std::vector<uint32_t> &children_of(uint32_t id);
	void drop(Object *server, uint32_t id);
	String part(const VgcssAccessNode &node, int which) const;
	void describe(Object *server, const RID &rid, const VgcssAccessNode &node, const Callable &act) const;

public:
	static Object *server();

	/// Reads the document, and takes what is gone or in another place out of the server, which forbids that in `write`. Returns
	/// whether there is news.
	bool read(VgcssEngine *engine);
	/// Only for `NOTIFICATION_ACCESSIBILITY_UPDATE`. `act` gets what the tool says, the element and the action.
	void write(const RID &owner, const Callable &act);
	/// The server has no element of this document any more.
	void forget();
	RID element(uint32_t id) const;
};

} // namespace godot
